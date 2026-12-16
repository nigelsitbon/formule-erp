// Chargement des données nettoyées dans une marque, puis contrôles chiffrés.
// Tout se passe dans une seule transaction : un essai à blanc (dry_run) fait exactement le même travail,
// y compris les contrôles de la base, puis annule le chargement et ne garde que le rapport et les anomalies.
// Rejouable : un article est retrouvé par son ancien code BC, un tiers ou un emplacement par son code.
import type pg from 'pg';
import { loadSettings, nextCode, type Kind as SettingsKind } from '../../brand-settings.js';
import { upsertBom } from '../../routes/catalogue.js';
import type { CleanDataset, RawDataset } from './types.js';

import { STOCK_LOCATION } from './rules.js';
export { STOCK_LOCATION };

export interface Control { label: string; expected: number | string; actual: number | string; ok: boolean }
export interface RunReport {
  runId: string;
  mode: 'dry_run' | 'load';
  counts: Record<string, number>;
  controls: Control[];
  issues: { error: number; warning: number; info: number };
}

const CHANNEL_NAMES: Record<string, string> = { EXPORT: 'Export', FRANCE: 'France', WEB: 'Site web', INSTITUT: 'Institut' };

export async function loadClean(db: pg.PoolClient, raw: RawDataset, data: CleanDataset,
  opts: { mode: 'dry_run' | 'load'; source?: string; recode?: boolean }): Promise<RunReport> {
  const counts: Record<string, number> = {};
  const bump = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };
  await db.query('SAVEPOINT reprise');

  // ---------------------------------------------------------- Catégories
  const catId = new Map<string, string>();
  for (const c of data.categories) {
    const r = await db.query<{ id: string; inserted: boolean }>(
      `INSERT INTO product_categories (brand_id, code, name, family) VALUES (app_brand(), $1, $2, $3)
       ON CONFLICT (brand_id, code) DO UPDATE SET name = EXCLUDED.name, family = EXCLUDED.family
       RETURNING id, (xmax = 0) AS inserted`, [c.code, c.name, c.family]);
    catId.set(c.code, r.rows[0]!.id);
    bump(r.rows[0]!.inserted ? 'categories_created' : 'categories_updated');
  }

  // ---------------------------------------------------------- Articles
  const settings = opts.recode ? await loadSettings(db) : null;
  const existing = new Map((await db.query<{ id: string; legacy: string }>(
    'SELECT id, lower(legacy_ref) AS legacy FROM products WHERE legacy_ref IS NOT NULL')).rows.map((r) => [r.legacy, r.id]));
  const productIds = new Map<string, string>();
  for (const i of data.items) {
    const vals = [i.name, i.kind, i.unit, i.category ? catId.get(i.category) ?? null : null, i.volume, i.volumeUnit, i.ean, i.printedEan,
      i.range, i.flags, i.unitCost, i.listPrice, i.lotTracked, !i.archived, i.archived, i.archiveReason];
    const found = existing.get(i.legacyRef.toLowerCase());
    if (found) {
      await db.query(
        `UPDATE products SET name = $2, kind = $3, unit = $4, category_id = $5, volume = $6, volume_unit = $7, ean = $8, printed_ean = $9,
           range_name = $10, flags = $11, unit_cost = $12, list_price = $13, lot_tracked = $14, active = $15,
           archived_at = CASE WHEN $16 THEN COALESCE(archived_at, now()) END, archive_reason = $17
         WHERE id = $1`, [found, ...vals]);
      productIds.set(i.legacyRef, found);
      bump('items_updated');
    } else {
      const sku = settings ? await nextCode(db, settings, i.kind as SettingsKind) : i.legacyRef;
      const r = await db.query<{ id: string }>(
        `INSERT INTO products (brand_id, sku, legacy_ref, name, kind, unit, category_id, volume, volume_unit, ean, printed_ean,
           range_name, flags, unit_cost, list_price, lot_tracked, active, archived_at, archive_reason)
         VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CASE WHEN $17 THEN now() END, $18)
         RETURNING id`, [sku, i.legacyRef, ...vals]);
      productIds.set(i.legacyRef, r.rows[0]!.id);
      bump('items_created');
    }
    if (i.archived) bump('items_archived');
  }

  // ---------------------------------------------------------- Tiers
  const channelIds = new Map<string, string>();
  for (const code of new Set(data.parties.map((p) => p.channel).filter((c): c is string => !!c))) {
    const r = await db.query<{ id: string }>(
      `INSERT INTO channels (brand_id, code, name) VALUES (app_brand(), $1, $2)
       ON CONFLICT (brand_id, code) DO UPDATE SET code = EXCLUDED.code RETURNING id`, [code, CHANNEL_NAMES[code] ?? code]);
    channelIds.set(code, r.rows[0]!.id);
  }
  for (const p of data.parties) {
    const r = await db.query<{ inserted: boolean }>(
      `INSERT INTO parties (brand_id, code, name, roles, country, email, channel_id, blocked, archived_at, archive_reason)
       VALUES (app_brand(), $1, $2, $3::party_role[], $4, $5, $6, false, CASE WHEN $7 THEN now() END, $8)
       ON CONFLICT (brand_id, code) DO UPDATE SET name = EXCLUDED.name,
         roles = ARRAY(SELECT DISTINCT unnest(parties.roles || EXCLUDED.roles)),
         country = COALESCE(EXCLUDED.country, parties.country), email = COALESCE(EXCLUDED.email, parties.email),
         channel_id = COALESCE(EXCLUDED.channel_id, parties.channel_id),
         archived_at = CASE WHEN $7 THEN COALESCE(parties.archived_at, now()) END, archive_reason = EXCLUDED.archive_reason
       RETURNING (xmax = 0) AS inserted`,
      [p.code, p.name, p.roles, p.country, p.email, p.channel ? channelIds.get(p.channel) : null, p.archived, p.archiveReason]);
    bump(r.rows[0]!.inserted ? 'parties_created' : 'parties_updated');
    if (p.archived) bump('parties_archived');
  }

  // ---------------------------------------------------------- Emplacements
  const locs = [...data.locations, { code: STOCK_LOCATION, name: 'Stock BC à ventiler par dépôt', kind: 'virtual' as const, party: null, archived: false, archiveReason: null }];
  for (const l of locs) {
    await db.query(
      `INSERT INTO locations (brand_id, code, name, kind, party_id, archived_at, archive_reason)
       VALUES (app_brand(), $1, $2, $3, (SELECT id FROM parties WHERE code = $4), CASE WHEN $5 THEN now() END, $6)
       ON CONFLICT (brand_id, code) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, party_id = EXCLUDED.party_id,
         archived_at = CASE WHEN $5 THEN COALESCE(locations.archived_at, now()) END, archive_reason = EXCLUDED.archive_reason`,
      [l.code, l.name, l.kind, l.party, l.archived, l.archiveReason]);
    bump('locations');
  }

  // ---------------------------------------------------------- Stock : chaque (article, emplacement, lot) ramené à la quantité BC
  // Rejouable : on compare au stock déjà posé par les reprises précédentes et on n'écrit que l'écart.
  // Ce qui n'est plus dans BC (lot épuisé, dépôt vidé) est ramené à 0.
  const locIds = new Map((await db.query<{ id: string; code: string }>('SELECT id, code FROM locations')).rows.map((r) => [r.code, r.id]));
  const lotIds = new Map<string, string>();
  const lotFor = async (pid: string, l: CleanDataset['stock'][number]) => {
    if (!l.lot) return null;
    const key = `${pid}|${l.lot}`;
    if (lotIds.has(key)) return lotIds.get(key)!;
    const r = await db.query<{ id: string }>(
      `INSERT INTO lots (brand_id, product_id, code, produced_on, expires_on) VALUES (app_brand(), $1, $2, $3, $4)
       ON CONFLICT (brand_id, product_id, code) DO UPDATE SET expires_on = COALESCE(EXCLUDED.expires_on, lots.expires_on),
         produced_on = COALESCE(lots.produced_on, EXCLUDED.produced_on)
       RETURNING id`, [pid, l.lot, l.lotDate, l.expires]);
    lotIds.set(key, r.rows[0]!.id);
    return r.rows[0]!.id;
  };
  const target = new Map<string, { pid: string; loc: string; lot: string | null; qty: number }>();
  for (const l of data.stock) {
    const pid = productIds.get(l.item)!;
    const loc = locIds.get(l.location)!;
    const lot = await lotFor(pid, l);
    const key = `${pid}|${loc}|${lot ?? ''}`;
    const prev = target.get(key);
    target.set(key, { pid, loc, lot, qty: Math.round(((prev?.qty ?? 0) + l.qty) * 10000) / 10000 });
  }
  const pids = [...new Set([...productIds.values()])];
  const currentRows = (await db.query<{ product_id: string; location_id: string; lot_id: string | null; q: string }>(
    `SELECT product_id, location_id, lot_id, sum(qty) AS q FROM stock_movements WHERE product_id = ANY($1)
     GROUP BY 1, 2, 3 HAVING sum(qty) <> 0`, [pids])).rows;
  for (const r of currentRows) {
    const key = `${r.product_id}|${r.location_id}|${r.lot_id ?? ''}`;
    if (!target.has(key)) target.set(key, { pid: r.product_id, loc: r.location_id, lot: r.lot_id, qty: 0 });
  }
  const current = new Map(currentRows.map((r) => [`${r.product_id}|${r.location_id}|${r.lot_id ?? ''}`, Number(r.q)]));
  for (const [key, t] of target) {
    const delta = Math.round((t.qty - (current.get(key) ?? 0)) * 10000) / 10000;
    if (delta === 0) continue;
    await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, created_by)
                    VALUES (app_brand(), $1, $2, $3, $4, 'adjustment', 'Reprise BC', app_user())`, [t.pid, t.loc, t.lot, delta]);
    bump('stock_adjusted');
  }

  // ---------------------------------------------------------- Nomenclatures
  for (const b of data.boms) {
    const pid = productIds.get(b.product)!;
    const active = (await db.query<{ id: string; processing: string }>(
      'SELECT id, processing_cost AS processing FROM boms WHERE product_id = $1 AND subcontractor_id IS NULL AND active', [pid])).rows[0];
    if (active) {
      const lines = (await db.query<{ c: string; qty: string; scrap: string }>(
        `SELECT p.legacy_ref AS c, l.qty, l.scrap_pct AS scrap FROM bom_lines l JOIN products p ON p.id = l.component_id WHERE l.bom_id = $1`, [active.id])).rows;
      const key = (c: string, q: number, s: number) => `${c}|${q}|${s}`;
      const a = lines.map((l) => key(l.c, Number(l.qty), Number(l.scrap))).sort().join() + `|${Number(active.processing)}`;
      const z = b.lines.map((l) => key(l.component, l.qty, l.scrapPct)).sort().join() + `|${b.processingCost}`;
      if (a === z) { bump('boms_unchanged'); continue; }
    }
    const saved = await upsertBom(db, { productSku: b.product, name: 'Reprise BC', processingCost: b.processingCost, outputQty: 1,
      lines: b.lines.map((l) => ({ componentSku: l.component, qty: l.qty, unit: l.unit, scrapPct: l.scrapPct })) });
    await db.query('UPDATE boms SET source = $2, confidence = $3 WHERE id = $1', [saved.id, b.source, b.confidence]);
    bump(active ? 'boms_new_version' : 'boms_created');
  }

  // ---------------------------------------------------------- Contrôles chiffrés
  const one = async (sql: string, params: unknown[] = []) => Number((await db.query<{ n: string }>(sql, params)).rows[0]!.n);
  const legacy = data.items.map((i) => i.legacyRef);
  const controls: Control[] = [];
  const check = (label: string, expected: number | string, actual: number | string) => controls.push({ label, expected, actual, ok: expected === actual });
  const excludedOf = (e: string) => data.excluded.filter((x) => x.entity === e).length;

  check('Articles BC = articles repris', raw.items.length, await one('SELECT count(*) AS n FROM products WHERE legacy_ref = ANY($1)', [legacy]));
  check('Articles archivés comme prévu', data.items.filter((i) => i.archived).length,
    await one('SELECT count(*) AS n FROM products WHERE legacy_ref = ANY($1) AND archived_at IS NOT NULL', [legacy]));
  for (const unit of [...new Set(data.items.map((i) => i.unit))].sort()) {
    const expected = round4(data.items.filter((i) => i.unit === unit).reduce((s, i) => s + i.stock, 0));
    check(`Stock total en ${unit} (BC, négatifs ramenés à 0)`, expected, round4(await one(
      `SELECT COALESCE(sum(m.qty), 0) AS n FROM stock_movements m JOIN products p ON p.id = m.product_id
       WHERE p.unit = $1 AND p.legacy_ref = ANY($2)`, [unit, legacy])));
  }
  check(`Stock BC = lignes par emplacement et lot`, round4(data.items.reduce((s, i) => s + i.stock, 0)),
    round4(data.stock.reduce((s, l) => s + l.qty, 0)));
  check('Lignes de stock en dépôt d\'attente (non réparties)', new Set(data.stock.filter((l) => l.location === STOCK_LOCATION).map((l) => `${l.item}|${l.lot ?? ''}`)).size,
    await one(`SELECT count(*) AS n FROM (SELECT 1 FROM stock_movements m JOIN locations l ON l.id = m.location_id
      JOIN products p ON p.id = m.product_id WHERE l.code = $1 AND p.legacy_ref = ANY($2)
      GROUP BY m.product_id, m.lot_id HAVING sum(m.qty) <> 0) d`, [STOCK_LOCATION, legacy]));
  if (raw.bcBoms) {
    const linked = new Set(raw.bcBoms.links.map((l) => l.item)).size;
    const usedBoms = new Set(raw.bcBoms.links.map((k) => k.bom));
    const orphans = [...new Set(raw.bcBoms.lines.map((l) => l.bom))].filter((b) => !usedBoms.has(b)).length;
    check('Articles et nomenclatures du classeur BC = nomenclatures reprises + écartées', linked + orphans, data.boms.length + excludedOf('nomenclature'));
  } else {
    const outputs = new Set(raw.ofLines.map((l) => l.outputItem)).size;
    check('Articles fabriqués par OF = nomenclatures reprises + écartées', outputs, data.boms.length + excludedOf('nomenclature'));
  }
  check('Nomenclatures actives issues de la reprise', data.boms.length, await one(
    `SELECT count(*) AS n FROM boms b JOIN products p ON p.id = b.product_id WHERE b.active AND b.subcontractor_id IS NULL AND p.legacy_ref = ANY($1)`, [data.boms.map((b) => b.product)]));
  check('Lignes de nomenclature', data.boms.reduce((s, b) => s + b.lines.length, 0), await one(
    `SELECT count(*) AS n FROM bom_lines l JOIN boms b ON b.id = l.bom_id JOIN products p ON p.id = b.product_id
     WHERE b.active AND b.subcontractor_id IS NULL AND p.legacy_ref = ANY($1)`, [data.boms.map((b) => b.product)]));
  const merged = raw.vendors.length + raw.customers.length - data.parties.length;
  check('Fournisseurs + clients BC = tiers repris + fusionnés', raw.vendors.length + raw.customers.length,
    await one('SELECT count(*) AS n FROM parties WHERE code = ANY($1)', [data.parties.map((p) => p.code)]) + merged);
  check('Emplacements BC = repris + écartés', raw.locations.length,
    await one('SELECT count(*) AS n FROM locations WHERE code = ANY($1)', [data.locations.map((l) => l.code)]) + excludedOf('emplacement'));
  check('EAN en double entre produits actifs', 0, await one(
    `SELECT count(*) AS n FROM (SELECT ean FROM products WHERE ean IS NOT NULL AND archived_at IS NULL GROUP BY 1 HAVING count(*) > 1) d`));
  check('Produits vendus actifs sans catégorie', 0, await one(
    `SELECT count(*) AS n FROM products WHERE kind IN ('finished', 'kit') AND archived_at IS NULL AND category_id IS NULL AND legacy_ref = ANY($1)`, [legacy]));

  if (opts.mode === 'dry_run') await db.query('ROLLBACK TO SAVEPOINT reprise');
  else await db.query('RELEASE SAVEPOINT reprise');

  // Le rapport et les anomalies sont gardés dans les deux cas.
  const run = (await db.query<{ id: string }>(
    `INSERT INTO import_runs (brand_id, source, mode, finished_at, counts, controls, created_by)
     VALUES (app_brand(), $1, $2, now(), $3, $4, app_user()) RETURNING id`,
    [opts.source ?? 'bc-explorer', opts.mode, JSON.stringify(counts), JSON.stringify(controls)])).rows[0]!.id;
  await db.query(`UPDATE data_issues SET resolved_at = now() WHERE resolved_at IS NULL AND run_id IS NOT NULL`);
  for (let k = 0; k < data.issues.length; k += 500) {
    const chunk = data.issues.slice(k, k + 500);
    await db.query(
      `INSERT INTO data_issues (brand_id, run_id, entity, ref, code, severity, message)
       SELECT app_brand(), $1, e, r, c, s, m FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[]) AS t(e, r, c, s, m)`,
      [run, chunk.map((i) => i.entity), chunk.map((i) => i.ref), chunk.map((i) => i.code), chunk.map((i) => i.severity), chunk.map((i) => i.message)]);
  }
  const sev = (s: string) => data.issues.filter((i) => i.severity === s).length;
  return { runId: run, mode: opts.mode, counts, controls, issues: { error: sev('error'), warning: sev('warning'), info: sev('info') } };
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;
