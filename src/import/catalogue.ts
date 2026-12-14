import type pg from 'pg';
import { HttpError } from '../errors.js';
import { addSupplier, ensureLot, partyId, productId, setChannelPrice, subcontractorLocation, upsertBom } from '../routes/catalogue.js';
import type { Sheets } from './xlsx.js';

// Import du modèle Excel « catalogue » : c'est ainsi qu'une petite marque arrive, avec ses classeurs.
// Tout se fait dans une transaction : si une ligne est fausse, rien n'est écrit et le rapport dit où.
// Réimporter le même fichier ne crée pas de doublon (tiers et produits par code, stock ramené à la quantité indiquée).

export interface ImportReport {
  ok: boolean;
  counts: Record<string, number>;
  errors: { sheet: string; row: number; message: string }[];
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();

const ROLE_WORDS: Record<string, string> = {
  fournisseur: 'vendor', facconnier: 'subcontractor', faconnier: 'subcontractor', 'sous traitant': 'subcontractor',
  client: 'customer', distributeur: 'distributor', logisticien: 'logistician',
};
const KIND_WORDS: Record<string, string> = {
  'produit fini': 'finished', pf: 'finished', fini: 'finished', composant: 'component', mp: 'component',
  'matiere premiere': 'component', emballage: 'component', vrac: 'bulk', 'semi fini': 'bulk', service: 'service',
};

function rowsOf(sheets: Sheets, name: string, columns: Record<string, string[]>) {
  const key = Object.keys(sheets).find((k) => norm(k) === norm(name));
  if (!key) return [];
  const rows = sheets[key]!;
  const headerAt = rows.findIndex((r) => r.some((c) => c));
  if (headerAt < 0) return [];
  const header = rows[headerAt]!.map(norm);
  const index: Record<string, number> = {};
  for (const [field, aliases] of Object.entries(columns)) {
    const i = header.findIndex((h) => aliases.some((a) => h === norm(a)));
    if (i >= 0) index[field] = i;
  }
  return rows.slice(headerAt + 1)
    .map((r, i) => ({ line: headerAt + i + 2, get: (f: string) => (index[f] === undefined ? '' : (r[index[f]!] ?? '').trim()) }))
    .filter((r) => Object.keys(columns).some((f) => r.get(f)));
}

function number(raw: string, field: string): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.replace(/\s|€/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) throw new HttpError(400, `${field} : « ${raw} » n'est pas un nombre`);
  return n;
}
const yes = (raw: string) => !['non', 'no', 'false', '0'].includes(norm(raw));

export async function importCatalogue(db: pg.PoolClient, sheets: Sheets): Promise<ImportReport> {
  const report: ImportReport = { ok: true, counts: {}, errors: [] };
  const count = (k: string) => { report.counts[k] = (report.counts[k] ?? 0) + 1; };
  // Chaque ligne a son point de sauvegarde : une erreur est notée sans masquer les suivantes.
  const each = async (sheet: string, rows: ReturnType<typeof rowsOf>, fn: (r: (typeof rows)[number]) => Promise<void>) => {
    for (const r of rows) {
      await db.query('SAVEPOINT import_row');
      try {
        await fn(r);
        await db.query('RELEASE SAVEPOINT import_row');
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT import_row');
        report.errors.push({ sheet, row: r.line, message: e instanceof Error ? e.message : String(e) });
      }
    }
  };

  await each('Tiers', rowsOf(sheets, 'Tiers', {
    code: ['code'], name: ['nom', 'raison sociale'], roles: ['roles', 'role'], country: ['pays'], email: ['email', 'e mail'],
  }), async (r) => {
    const roles = r.get('roles').split(/[,;/]/).map((x) => ROLE_WORDS[norm(x)] ?? norm(x)).filter(Boolean);
    if (!r.get('code') || !r.get('name')) throw new Error('code et nom obligatoires');
    const bad = roles.find((x) => !['vendor', 'subcontractor', 'customer', 'distributor', 'logistician'].includes(x));
    if (bad || !roles.length) throw new Error(`rôle inconnu : ${bad ?? '(vide)'}`);
    await db.query(
      `INSERT INTO parties (brand_id, code, name, roles, country, email) VALUES (app_brand(), $1, $2, $3::party_role[], NULLIF($4, ''), NULLIF($5, ''))
       ON CONFLICT (brand_id, code) DO UPDATE SET name = EXCLUDED.name,
         roles = ARRAY(SELECT DISTINCT unnest(parties.roles || EXCLUDED.roles)), country = COALESCE(EXCLUDED.country, parties.country),
         email = COALESCE(EXCLUDED.email, parties.email)`,
      [r.get('code'), r.get('name'), roles, r.get('country').toUpperCase().slice(0, 2), r.get('email')]);
    count('tiers');
  });

  await each('Produits', rowsOf(sheets, 'Produits', {
    sku: ['sku', 'reference', 'ref'], name: ['nom', 'designation', 'libelle'], kind: ['type'], range: ['gamme'],
    volume: ['contenance'], volumeUnit: ['unite contenance'], ean: ['ean', 'gencode'], lot: ['suivi par lot', 'lot'],
  }), async (r) => {
    const kind = KIND_WORDS[norm(r.get('kind'))] ?? (['finished', 'component', 'bulk', 'service'].includes(r.get('kind')) ? r.get('kind') : '');
    if (!r.get('sku') || !r.get('name')) throw new Error('référence et nom obligatoires');
    if (!kind) throw new Error(`type inconnu : « ${r.get('kind')} » (produit fini, composant, vrac ou service)`);
    const unit = norm(r.get('volumeUnit'));
    await db.query(
      `INSERT INTO products (brand_id, sku, name, kind, range_name, volume, volume_unit, ean, lot_tracked)
       VALUES (app_brand(), $1, $2, $3, NULLIF($4, ''), $5, NULLIF($6, ''), NULLIF($7, ''), $8)
       ON CONFLICT (brand_id, sku) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, range_name = EXCLUDED.range_name,
         volume = EXCLUDED.volume, volume_unit = EXCLUDED.volume_unit, ean = EXCLUDED.ean, lot_tracked = EXCLUDED.lot_tracked`,
      [r.get('sku'), r.get('name'), kind, r.get('range'), number(r.get('volume'), 'contenance') ?? null,
        ['ml', 'g'].includes(unit) ? unit : '', r.get('ean'), r.get('lot') ? yes(r.get('lot')) : kind === 'finished']);
    count('produits');
  });

  await each('Achats', rowsOf(sheets, 'Achats', {
    sku: ['sku', 'reference', 'composant'], vendor: ['fournisseur'], vendorRef: ['ref fournisseur', 'reference fournisseur'],
    description: ['description fournisseur', 'description'], unitPrice: ['prix unitaire', 'pu', 'prix unitaire ht'],
    perThousand: ['prix au mille', 'prix par mille ht', 'prix au mille ht'], moq: ['moq'], packaging: ['conditionnement', 'conditionne'],
  }), async (r) => {
    const unit = number(r.get('unitPrice'), 'prix unitaire') ?? (number(r.get('perThousand'), 'prix au mille') ?? NaN) / 1000;
    if (!Number.isFinite(unit)) throw new Error('prix unitaire ou prix au mille obligatoire');
    await addSupplier(db, r.get('sku'), { vendorCode: r.get('vendor'), vendorRef: r.get('vendorRef') || undefined,
      vendorDescription: r.get('description') || undefined, unitPrice: unit, moq: number(r.get('moq'), 'MOQ'),
      packaging: r.get('packaging') || undefined, isDefault: true });
    count('achats');
  });

  // Les lignes de nomenclature sont regroupées par produit et façonnier, puis enregistrées en une version.
  const bomRows = rowsOf(sheets, 'Nomenclatures', {
    product: ['produit', 'produit fini', 'sku produit'], subcontractor: ['faconnier'], processing: ['facon', 'cout de facon'],
    component: ['composant', 'sku composant'], qty: ['quantite', 'qte', 'qte pour 1 produit'], unit: ['unite'], scrap: ['perte %', 'perte'],
  });
  const groups = new Map<string, typeof bomRows>();
  for (const r of bomRows) {
    const k = `${r.get('product')}|${r.get('subcontractor')}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const rows of groups.values()) {
    await each('Nomenclatures', [rows[0]!], async () => {
      const first = rows[0]!;
      const lines = rows.map((r) => ({ componentSku: r.get('component'), qty: number(r.get('qty'), 'quantité') ?? 1,
        unit: r.get('unit') || 'u', scrapPct: number(r.get('scrap'), 'perte') ?? 0 }));
      const processing = rows.map((r) => number(r.get('processing'), 'façon')).find((x) => x !== undefined) ?? 0;
      if (await sameAsActive(db, first.get('product'), first.get('subcontractor'), processing, lines)) return;
      await upsertBom(db, { productSku: first.get('product'), subcontractorCode: first.get('subcontractor') || undefined,
        processingCost: processing, outputQty: 1, lines });
      count('nomenclatures');
    });
  }

  await each('Prix', rowsOf(sheets, 'Prix', {
    sku: ['produit', 'sku', 'reference'], channel: ['canal'], price: ['prix ht', 'prix'], ttc: ['prix ttc'], vat: ['tva', 'tva %'],
  }), async (r) => {
    // Les prix sont stockés HT. Un prix public TTC est accepté et ramené en HT (TVA 20 % par défaut).
    const ttc = number(r.get('ttc'), 'prix TTC');
    const vat = number(r.get('vat'), 'TVA') ?? 20;
    const price = number(r.get('price'), 'prix') ?? (ttc === undefined ? undefined : Math.round((ttc / (1 + vat / 100)) * 100) / 100);
    if (price === undefined) throw new Error('prix HT ou prix TTC obligatoire');
    await setChannelPrice(db, r.get('channel').toUpperCase(), r.get('sku'), price);
    count('prix');
  });

  // Stock : la quantité indiquée devient le stock de l'emplacement (on enregistre l'écart, avec sa raison).
  await each('Stock', rowsOf(sheets, 'Stock', {
    sku: ['sku', 'reference', 'composant', 'produit'], location: ['emplacement', 'entrepot', 'faconnier', 'depot'],
    lot: ['lot'], qty: ['quantite', 'qte'],
  }), async (r) => {
    const pid = await productId(db, r.get('sku'));
    const loc = await locationFor(db, r.get('location'));
    const lot = r.get('lot') ? await ensureLot(db, pid, r.get('lot')) : null;
    const target = number(r.get('qty'), 'quantité') ?? 0;
    const current = Number((await db.query<{ q: string }>(
      `SELECT COALESCE(SUM(qty), 0) AS q FROM stock_movements WHERE product_id = $1 AND location_id = $2 AND lot_id IS NOT DISTINCT FROM $3`,
      [pid, loc, lot])).rows[0]!.q);
    if (target !== current) {
      await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, created_by)
                      VALUES (app_brand(), $1, $2, $3, $4, 'adjustment', 'import Excel', app_user())`, [pid, loc, lot, target - current]);
    }
    count('stock');
  });

  report.ok = report.errors.length === 0;
  return report;
}

// Emplacement par son code, ou par le code d'un façonnier ou d'un logisticien (créé s'il manque).
async function locationFor(db: pg.PoolClient, code: string): Promise<string> {
  if (!code) throw new Error('emplacement obligatoire');
  const loc = (await db.query<{ id: string }>('SELECT id FROM locations WHERE code = $1', [code])).rows[0];
  if (loc) return loc.id;
  const party = (await db.query<{ id: string; roles: string[] }>('SELECT id, roles::text[] AS roles FROM parties WHERE code = $1', [code])).rows[0];
  if (party?.roles.includes('subcontractor')) return subcontractorLocation(db, party.id);
  if (party?.roles.includes('logistician')) {
    return (await db.query<{ id: string }>(`INSERT INTO locations (brand_id, code, name, kind, party_id) VALUES (app_brand(), $1, $1, 'warehouse', $2) RETURNING id`,
      [code, party.id])).rows[0]!.id;
  }
  throw new Error(`emplacement inconnu : ${code}`);
}

async function sameAsActive(db: pg.PoolClient, sku: string, sub: string, processing: number,
  lines: { componentSku: string; qty: number; unit: string; scrapPct: number }[]): Promise<boolean> {
  const pid = await productId(db, sku);
  const sid = sub ? await partyId(db, sub, 'subcontractor') : null;
  const bom = (await db.query<{ id: string; processing_cost: string }>(
    'SELECT id, processing_cost FROM boms WHERE product_id = $1 AND subcontractor_id IS NOT DISTINCT FROM $2 AND active', [pid, sid])).rows[0];
  if (!bom || Number(bom.processing_cost) !== processing) return false;
  const current = (await db.query<{ sku: string; qty: string; unit: string; scrap_pct: string }>(
    'SELECT p.sku, l.qty, l.unit, l.scrap_pct FROM bom_lines l JOIN products p ON p.id = l.component_id WHERE l.bom_id = $1', [bom.id])).rows;
  const key = (s: string, q: number, u: string, sc: number) => `${s}|${q}|${u}|${sc}`;
  const a = current.map((c) => key(c.sku, Number(c.qty), c.unit, Number(c.scrap_pct))).sort();
  const b = lines.map((l) => key(l.componentSku, l.qty, l.unit, l.scrapPct)).sort();
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
