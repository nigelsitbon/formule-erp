import { createHash } from 'node:crypto';
import type pg from 'pg';
import { getPool, withContext, type Context } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { ensureLot } from '../routes/catalogue.js';
import { audit } from '../routes/sales.js';
import { confirmShipment } from '../routes/fulfilment.js';
import { removeStock } from '../stock.js';
import { adapterFor } from './adapters/index.js';
import type { InboundItem, PrepOrder, PrepReport, StockSnapshot, TrackingReport } from './format.js';
import { transportFor } from './transport.js';

// Moteur des échanges avec les logisticiens. Il ne connaît que le format commun (format.ts) ;
// le traducteur du dépôt (adapters/) et son transport (transport.ts) font le reste.
//
// Règles (fiche bible technique/08) :
//  - tout fichier, aller ou retour, est gardé brut dans integration_messages, avec un état lisible ;
//  - un nom de fichier reçu deux fois avec le même contenu ne refait rien ; avec un autre contenu, il est refusé ;
//  - chaque élément d'un fichier (un BL, un état de stock) s'applique dans sa propre transaction, une seule fois
//    (clé = fichier + élément) ; un élément en erreur reste visible et se rejoue sans risque ;
//  - une ligne absente du compte rendu compte zéro parti (confirmShipment), jamais « servie ».

interface Connector {
  id: string; location_id: string; location: string; adapter: string; transport: string;
  settings: unknown; secret_ref: string | null; active: boolean; lot_policy: 'erp' | 'depot';
}

export async function loadConnector(db: pg.PoolClient, locationId: string): Promise<Connector> {
  const c = (await db.query<Connector>(
    `SELECT c.id, c.location_id, l.code AS location, c.adapter, c.transport, c.settings, c.secret_ref, c.active, c.lot_policy
     FROM warehouse_connectors c JOIN locations l ON l.id = c.location_id WHERE c.location_id = $1`, [locationId])).rows[0];
  if (!c) throw new HttpError(404, "Ce dépôt n'a pas de connecteur logisticien");
  return c;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

// ---------------------------------------------------------------- Correspondance des codes

// Code reçu du dépôt → article : correspondance du dépôt, sinon notre code, sinon l'EAN (s'il désigne un seul article).
export async function productForCode(db: pg.PoolClient, locationId: string, code: string) {
  const mapped = (await db.query<{ id: string; sku: string }>(
    `SELECT p.id, p.sku FROM warehouse_item_codes w JOIN products p ON p.id = w.product_id
     WHERE w.location_id = $1 AND w.external_code = $2`, [locationId, code])).rows[0];
  if (mapped) return mapped;
  const bySku = (await db.query<{ id: string; sku: string }>('SELECT id, sku FROM products WHERE sku = $1', [code])).rows[0];
  if (bySku) return bySku;
  const byEan = (await db.query<{ id: string; sku: string }>('SELECT id, sku FROM products WHERE ean = $1 LIMIT 2', [code])).rows;
  return byEan.length === 1 ? byEan[0]! : null;
}

// ---------------------------------------------------------------- Aller : ordres de préparation

export async function buildPrepOrder(db: pg.PoolClient, shipmentId: string): Promise<PrepOrder> {
  const h = (await db.query<{ number: string; location_id: string; created_on: string; order: string; external_ref: string | null;
    requested_on: string | null; address: string | null; code: string; name: string; country: string | null }>(
    `SELECT s.number, s.location_id, to_char(s.created_at, 'YYYY-MM-DD') AS created_on, o.number AS order, o.external_ref,
            to_char(o.requested_on, 'YYYY-MM-DD') AS requested_on,
            COALESCE(o.shipping_address, p.shipping_address, p.billing_address) AS address, p.code, p.name, p.country
     FROM shipments s JOIN sales_orders o ON o.id = s.order_id JOIN parties p ON p.id = o.party_id WHERE s.id = $1`, [shipmentId])).rows[0]!;
  const rows = (await db.query<{ id: string; seq: number; sku: string; name: string; code: string; lot: string | null; expires_on: string | null; qty: string }>(
    `SELECT sl.id, ol.seq, p.sku, p.name, COALESCE(w.external_code, p.sku) AS code, lo.code AS lot,
            to_char(lo.expires_on, 'YYYY-MM-DD') AS expires_on, sl.qty_requested AS qty
     FROM shipment_lines sl JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products p ON p.id = ol.product_id
     LEFT JOIN lots lo ON lo.id = sl.lot_id
     LEFT JOIN warehouse_item_codes w ON w.product_id = p.id AND w.location_id = $2
     WHERE sl.shipment_id = $1 ORDER BY ol.seq, lo.expires_on NULLS LAST, lo.code NULLS LAST, sl.id`, [shipmentId, h.location_id])).rows;
  // Une ligne par lot, numérotée ligne-rang (3-001, 3-002) : le dépôt répond ligne par ligne, rien n'est regroupé.
  const rank = new Map<number, number>();
  const lines = rows.map((r) => {
    const k = (rank.get(r.seq) ?? 0) + 1;
    rank.set(r.seq, k);
    return { shipmentLineId: r.id, lineRef: `${r.seq}-${String(k).padStart(3, '0')}`, code: r.code, sku: r.sku, name: r.name, qty: Number(r.qty), lot: r.lot, expiresOn: r.expires_on };
  });
  return { shipment: h.number, order: h.order, customerRef: h.external_ref, createdOn: h.created_on, requestedOn: h.requested_on,
    shipTo: { code: h.code, name: h.name, address: h.address, country: h.country }, lines };
}

// Prépare les fichiers aller des BL « à préparer » de ce dépôt qui ne sont pas encore partis chez le logisticien,
// puis les dépose. Un dépôt raté reste en file (queued / error) et repart au passage suivant, sous le même nom de fichier.
export async function pushPending(ctx: Context, locationId: string) {
  const { connector, queued } = await withContext(ctx, async (db) => {
    const c = await loadConnector(db, locationId);
    const adapter = adapterFor(c.adapter);
    const fresh = (await db.query<{ id: string; number: string }>(
      `SELECT s.id, s.number FROM shipments s WHERE s.location_id = $1 AND s.status = 'to_prepare'
         AND NOT EXISTS (SELECT 1 FROM integration_messages m WHERE m.location_id = $1 AND m.direction = 'out'
                         AND m.kind = 'prep_order' AND m.external_ref = s.number)
       ORDER BY s.number`, [locationId])).rows;
    for (const s of fresh) {
      const order = await buildPrepOrder(db, s.id);
      const file = adapter.writePrepOrder(order);
      await db.query(
        `INSERT INTO integration_messages (brand_id, partner, direction, kind, external_ref, payload, status, detail, location_id, file_name, content_hash)
         VALUES (app_brand(), $1, 'out', 'prep_order', $2, $3, 'queued', $4, $5, $6, $7)`,
        [c.adapter, s.number, JSON.stringify({ order, content: file.content }),
          c.transport === 'manual' ? 'À télécharger et transmettre au dépôt' : null, locationId, file.fileName,
          createHash('sha256').update(file.content).digest('hex')]);
    }
    const waiting = c.transport === 'manual' ? [] : (await db.query<{ id: string; file_name: string; content: string }>(
      `SELECT id, file_name, payload->>'content' AS content FROM integration_messages
       WHERE location_id = $1 AND direction = 'out' AND status IN ('queued', 'error') ORDER BY created_at`, [locationId])).rows;
    return { connector: c, queued: waiting };
  });
  if (connector.transport === 'manual' || !queued.length) return { sent: [] as string[], failed: [] as string[] };
  const transport = transportFor(connector.transport, connector.settings, connector.secret_ref);
  const sent: string[] = [];
  const failed: string[] = [];
  for (const m of queued) {
    let error: string | null = null;
    try { await transport.put(m.file_name, m.content); } catch (e) { error = errText(e); }
    await withContext(ctx, (db) => db.query(
      `UPDATE integration_messages SET status = $2, detail = $3, processed_at = CASE WHEN $3::text IS NULL THEN now() END WHERE id = $1`,
      [m.id, error ? 'error' : 'sent', error]));
    (error ? failed : sent).push(m.file_name);
  }
  return { sent, failed };
}

// ---------------------------------------------------------------- Retour : fichiers reçus

export async function ingestFile(ctx: Context, locationId: string, fileName: string, content: string) {
  const hash = createHash('sha256').update(content).digest('hex');
  const { id, replay } = await withContext(ctx, async (db) => {
    const c = await loadConnector(db, locationId);
    const prev = (await db.query<{ id: string; content_hash: string }>(
      `SELECT id, content_hash FROM integration_messages WHERE location_id = $1 AND direction = 'in' AND file_name = $2 FOR UPDATE`,
      [locationId, fileName])).rows[0];
    if (prev) {
      if (prev.content_hash !== hash) {
        throw new HttpError(409, `${fileName} a déjà été reçu avec un autre contenu : refusé. Demandez au dépôt un nom de fichier unique.`);
      }
      return { id: prev.id, replay: true };
    }
    let kind = 'unknown';
    let detail: string | null = null;
    try { kind = adapterFor(c.adapter).readFile(fileName, content).kind; } catch (e) { detail = errText(e); }
    const r = (await db.query<{ id: string }>(
      `INSERT INTO integration_messages (brand_id, partner, direction, kind, payload, status, detail, location_id, file_name, content_hash)
       VALUES (app_brand(), $1, 'in', $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [c.adapter, kind, JSON.stringify({ content }), detail ? 'error' : 'received', detail, locationId, fileName, hash])).rows[0]!;
    await audit(db, 'integration_message', r.id, 'receive', { file: fileName, kind });
    return { id: r.id, replay: false };
  });
  const result = await processMessage(ctx, id);
  return { ...result, replay };
}

type ItemOutcome = { status: 'processed' | 'discrepancy'; detail: string | null };

// Traite (ou reprend) un fichier reçu : chaque élément pas encore appliqué l'est, une fois.
export async function processMessage(ctx: Context, messageId: string) {
  const m = await withContext(ctx, async (db) => (await db.query<{ id: string; file_name: string; location_id: string; adapter: string; content: string; direction: string }>(
    `SELECT m.id, m.file_name, m.location_id, c.adapter, m.payload->>'content' AS content, m.direction
     FROM integration_messages m JOIN warehouse_connectors c ON c.location_id = m.location_id WHERE m.id = $1`, [messageId])).rows[0]);
  if (!m) throw new HttpError(404, 'Fichier inconnu');
  if (m.direction !== 'in') throw new HttpError(409, "Seul un fichier reçu du dépôt se traite");
  let parsed;
  try {
    parsed = adapterFor(m.adapter).readFile(m.file_name, m.content);
  } catch (e) {
    await withContext(ctx, (db) => db.query(`UPDATE integration_messages SET status = 'error', detail = $2 WHERE id = $1`, [m.id, errText(e)]));
    return messageSummary(ctx, m.id);
  }
  if (!parsed.items.length && !parsed.errors.length) {
    await withContext(ctx, (db) => db.query(`UPDATE integration_messages SET status = 'error', detail = 'Fichier vide' WHERE id = $1`, [m.id]));
    return messageSummary(ctx, m.id);
  }
  for (const err of parsed.errors) await recordError(ctx, m.id, `ligne-${err.lineNo}`, [err.lineNo], err.detail);
  for (const item of parsed.items) await applyItem(ctx, m, item);
  await withContext(ctx, (db) => db.query(
    `UPDATE integration_messages SET processed_at = now(), detail = NULL,
       status = (SELECT CASE WHEN bool_or(i.status = 'error') THEN 'error' WHEN bool_or(i.status = 'discrepancy') THEN 'discrepancy'
                             ELSE 'processed' END::message_status
                 FROM integration_message_items i WHERE i.message_id = $1)
     WHERE id = $1 AND EXISTS (SELECT 1 FROM integration_message_items i WHERE i.message_id = $1)`, [m.id]));
  return messageSummary(ctx, m.id);
}

async function recordError(ctx: Context, messageId: string, key: string, lineNos: number[], detail: string) {
  await withContext(ctx, (db) => db.query(
    `INSERT INTO integration_message_items (brand_id, message_id, item_key, line_nos, status, detail)
     VALUES (app_brand(), $1, $2, $3, 'error', $4)
     ON CONFLICT (message_id, item_key) DO UPDATE SET attempts = integration_message_items.attempts + 1, detail = EXCLUDED.detail, updated_at = now()
     WHERE integration_message_items.status = 'error'`, [messageId, key, lineNos, detail]));
}

async function applyItem(ctx: Context, m: { id: string; location_id: string; file_name: string }, item: InboundItem) {
  try {
    await withContext(ctx, async (db) => {
      // La clé (fichier + élément) est prise dans la transaction de l'opération : déjà appliqué → on ne refait rien ;
      // deux traitements simultanés → le second attend le premier puis ne trouve plus rien à faire.
      const claim = await db.query(
        `INSERT INTO integration_message_items (brand_id, message_id, item_key, line_nos, status)
         VALUES (app_brand(), $1, $2, $3, 'processed')
         ON CONFLICT (message_id, item_key) DO UPDATE SET attempts = integration_message_items.attempts + 1, updated_at = now()
         WHERE integration_message_items.status = 'error' RETURNING id`, [m.id, item.key, item.lineNos]);
      if (!claim.rowCount) return;
      let out: ItemOutcome;
      if (item.kind === 'prep_report') out = await applyPrepReport(db, m.location_id, item.data, (await loadConnector(db, m.location_id)).lot_policy);
      else if (item.kind === 'tracking') out = await applyTracking(db, m.location_id, m.id, item.data);
      else out = await applyStockSnapshot(db, m.location_id, m.id, item.data);
      await db.query('UPDATE integration_message_items SET status = $2, detail = $3, updated_at = now() WHERE id = $1',
        [claim.rows[0].id, out.status, out.detail]);
    });
  } catch (e) {
    await recordError(ctx, m.id, item.key, item.lineNos, errText(e));
  }
}

async function shipmentAt(db: pg.PoolClient, locationId: string, number: string) {
  const s = (await db.query<{ id: string; location_id: string; status: string }>(
    'SELECT id, location_id, status FROM shipments WHERE number = $1', [number])).rows[0];
  if (!s) throw new Error(`Bon de livraison inconnu : ${number}`);
  if (s.location_id !== locationId) throw new Error(`${number} n'a pas été envoyé à ce dépôt`);
  return s;
}

// Compte rendu de préparation → confirmation du BL (même règle qu'à l'écran : ligne absente = zéro parti, écart mis de côté).
//   lot_policy = erp    le dépôt doit servir le lot de l'ordre ; un autre lot est une erreur
//   lot_policy = depot  le dépôt choisit (Le Roy) : une ligne-rang peut revenir avec plusieurs lots, le stock sort des lots partis
async function applyPrepReport(db: pg.PoolClient, locationId: string, r: PrepReport, lotPolicy: 'erp' | 'depot'): Promise<ItemOutcome> {
  const s = await shipmentAt(db, locationId, r.shipment);
  if (s.status !== 'to_prepare') throw new Error(`${r.shipment} est déjà ${s.status === 'shipped' ? 'confirmé' : 'annulé'} dans l'ERP : à vérifier`);
  const stored = (await db.query<{ order: PrepOrder }>(
    `SELECT payload->'order' AS order FROM integration_messages
     WHERE location_id = $1 AND direction = 'out' AND kind = 'prep_order' AND external_ref = $2`, [locationId, r.shipment])).rows[0]?.order;
  const sent = stored?.lines.every((l) => l.shipmentLineId) ? stored : await buildPrepOrder(db, s.id);
  const byRef = new Map(sent.lines.map((l) => [l.lineRef, l]));
  // Chaque ligne du compte rendu → la ligne de l'ordre qu'elle sert (par ligne-rang, sinon par article).
  const served = new Map<string, { ref: (typeof sent.lines)[number]; qty: number; lots: { lot: string | null; qty: number }[] }>();
  for (const l of r.lines) {
    let ref = l.lineRef ? byRef.get(l.lineRef) : undefined;
    if (l.lineRef && !ref) throw new Error(`ligne ${l.lineNo} : ligne-rang ${l.lineRef} absente de l'ordre envoyé`);
    if (ref && ref.code !== l.code && ref.sku !== l.code && (await productForCode(db, locationId, l.code))?.sku !== ref.sku) {
      throw new Error(`ligne ${l.lineNo} : ${l.code} préparé au lieu de ${ref.code} (ligne ${l.lineRef})`);
    }
    if (!ref) {
      const p = await productForCode(db, locationId, l.code);
      if (!p) throw new Error(`ligne ${l.lineNo} : article inconnu « ${l.code} »`);
      ref = sent.lines.find((x) => x.sku === p.sku && (served.get(x.shipmentLineId!)?.qty ?? 0) < x.qty
        && (lotPolicy === 'depot' || !l.lot || !x.lot || x.lot === l.lot));
      if (!ref) throw new Error(`ligne ${l.lineNo} : ${p.sku}${l.lot ? ` lot ${l.lot}` : ''} n'est pas sur ce bon de livraison`);
    }
    if (lotPolicy === 'erp' && ref.lot && l.lot && ref.lot !== l.lot) throw new Error(`ligne ${l.lineNo} : lot ${l.lot} préparé au lieu du lot ${ref.lot} demandé`);
    const cur = served.get(ref.shipmentLineId!) ?? { ref, qty: 0, lots: [] };
    cur.qty += l.qty;
    cur.lots.push({ lot: l.lot ?? (lotPolicy === 'depot' ? null : ref.lot), qty: l.qty });
    served.set(ref.shipmentLineId!, cur);
  }
  for (const v of served.values()) {
    if (v.qty > v.ref.qty + 1e-9) throw new Error(`${v.ref.sku} (ligne ${v.ref.lineRef}) : ${v.qty} préparé pour ${v.ref.qty} demandé`);
  }
  const lines = [...served.values()].map((v) => ({ sku: v.ref.sku, lot: v.ref.lot ?? undefined, qty: v.qty }));
  const actual = lotPolicy === 'depot' ? new Map([...served].map(([id, v]) => [id, v.lots])) : undefined;
  await confirmShipment(db, r.shipment, { lines, shippedOn: r.preparedOn ?? undefined }, actual);
  const gaps = (await db.query<{ sku: string; lot: string | null; qty_requested: string; qty_shipped: string; gap_reason: string }>(
    `SELECT p.sku, lo.code AS lot, sl.qty_requested, sl.qty_shipped, sl.gap_reason
     FROM shipment_lines sl JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products p ON p.id = ol.product_id
     LEFT JOIN lots lo ON lo.id = sl.lot_id WHERE sl.shipment_id = $1 AND sl.gap_action IS NOT NULL ORDER BY ol.seq`, [s.id])).rows;
  const notes = (await db.query<{ sku: string; note: string }>(
    `SELECT p.sku, x.note FROM shipment_line_lots x JOIN shipment_lines sl ON sl.id = x.shipment_line_id
     JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products p ON p.id = ol.product_id
     WHERE sl.shipment_id = $1 AND x.note IS NOT NULL ORDER BY ol.seq`, [s.id])).rows;
  if (!gaps.length && !notes.length) return { status: 'processed', detail: `${r.shipment} confirmé, tout est parti` };
  const parts = [
    ...gaps.map((g) => `${g.sku}${g.lot ? ` lot ${g.lot}` : ''} ${Number(g.qty_shipped)}/${Number(g.qty_requested)} (${g.gap_reason})`),
    ...notes.map((n) => `${n.sku} : ${n.note}`),
  ];
  return { status: 'discrepancy', detail: `${r.shipment} confirmé avec écart : ${parts.join(' ; ')}` };
}

async function applyTracking(db: pg.PoolClient, locationId: string, messageId: string, parcels: TrackingReport[]): Promise<ItemOutcome> {
  const s = await shipmentAt(db, locationId, parcels[0]!.shipment);
  for (const p of parcels) {
    const dup = (await db.query('SELECT 1 FROM shipment_parcels WHERE shipment_id = $1 AND carrier = $2 AND tracking IS NOT DISTINCT FROM $3',
      [s.id, p.carrier, p.tracking])).rowCount;
    if (dup) continue;
    await db.query(`INSERT INTO shipment_parcels (brand_id, shipment_id, carrier, tracking, weight_kg, cod_amount, message_id)
                    VALUES (app_brand(), $1, $2, $3, $4, $5, $6)`, [s.id, p.carrier, p.tracking, p.weightKg ?? null, p.codAmount ?? null, messageId]);
  }
  const first = parcels.find((p) => p.tracking) ?? parcels[0]!;
  await db.query('UPDATE shipments SET carrier = COALESCE(carrier, $2), tracking = COALESCE(tracking, $3) WHERE id = $1',
    [s.id, first.carrier, first.tracking]);
  const cod = parcels.reduce((t, p) => t + (p.codAmount ?? 0), 0);
  return { status: 'processed', detail: `${parcels.length} envoi(s) sur ${parcels[0]!.shipment}`
    + `${parcels.some((p) => p.tracking) ? '' : ', sans n° de suivi (messagerie)'}${cod ? `, contre-remboursement ${cod.toFixed(2)} €` : ''}` };
}

// ---------------------------------------------------------------- Rapprochement de stock

async function applyStockSnapshot(db: pg.PoolClient, locationId: string, messageId: string, snap: StockSnapshot): Promise<ItemOutcome> {
  type Row = { productId: string | null; code: string | null; lotId: string | null; lotCode: string | null; depot: number; erp: number; pending: number };
  const rows = new Map<string, Row>();
  const key = (product: string, lot: string | null) => `${product}|${lot ?? ''}`;
  // Ce que dit l'ERP : le dépôt et ses emplacements rattachés (écarts à vérifier, défectueux), physiquement chez le logisticien.
  for (const r of (await db.query<{ product_id: string; lot_id: string | null; lot: string | null; qty: string }>(
    `SELECT s.product_id, s.lot_id, lo.code AS lot, SUM(s.qty) AS qty FROM stock_levels s JOIN locations l ON l.id = s.location_id
     LEFT JOIN lots lo ON lo.id = s.lot_id WHERE l.id = $1 OR l.parent_id = $1
     GROUP BY s.product_id, s.lot_id, lo.code HAVING SUM(s.qty) <> 0`, [locationId])).rows) {
    rows.set(key(r.product_id, r.lot), { productId: r.product_id, code: null, lotId: r.lot_id, lotCode: r.lot, depot: 0, erp: Number(r.qty), pending: 0 });
  }
  // Ce que dit le dépôt.
  for (const l of snap.lines) {
    const p = await productForCode(db, locationId, l.code);
    const k = p ? key(p.id, l.lot) : `?${l.code}|${l.lot ?? ''}`;
    const row = rows.get(k) ?? { productId: p?.id ?? null, code: null, lotId: null, lotCode: l.lot, depot: 0, erp: 0, pending: 0 };
    row.code = l.code;
    row.depot += l.qty;
    if (p && l.lot && !row.lotId) {
      row.lotId = (await db.query<{ id: string }>('SELECT id FROM lots WHERE product_id = $1 AND code = $2', [p.id, l.lot])).rows[0]?.id ?? null;
    }
    rows.set(k, row);
  }
  // Ce qui est sur un BL envoyé au dépôt et pas encore confirmé : il l'a peut-être déjà sorti.
  for (const r of (await db.query<{ product_id: string; lot: string | null; qty: string }>(
    `SELECT ol.product_id, lo.code AS lot, SUM(sl.qty_requested) AS qty FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id
     JOIN sales_order_lines ol ON ol.id = sl.order_line_id LEFT JOIN lots lo ON lo.id = sl.lot_id
     WHERE s.location_id = $1 AND s.status = 'to_prepare' GROUP BY ol.product_id, lo.code`, [locationId])).rows) {
    const row = rows.get(key(r.product_id, r.lot));
    if (row) row.pending = Number(r.qty);
  }
  const count = (await db.query<{ id: string; number: string }>(
    `INSERT INTO stock_counts (brand_id, number, location_id, as_of, message_id)
     VALUES (app_brand(), next_number('stock_count', 'RS'), $1, $2::date, $3) RETURNING id, number`, [locationId, snap.asOf, messageId])).rows[0]!;
  let gaps = 0;
  let unknown = 0;
  for (const r of rows.values()) {
    if (r.depot !== r.erp) gaps++;
    if (!r.productId) unknown++;
    await db.query(
      `INSERT INTO stock_count_lines (brand_id, count_id, product_id, external_code, lot_id, lot_code, qty_depot, qty_erp, qty_pending)
       VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8)`,
      [count.id, r.productId, r.code, r.lotId, r.lotCode, r.depot, r.erp, r.pending]);
  }
  await audit(db, 'stock_count', count.id, 'import', { lines: rows.size, gaps, unknown });
  if (!gaps) return { status: 'processed', detail: `${count.number} : stock identique au dépôt (${rows.size} lignes)` };
  return { status: 'discrepancy', detail: `${count.number} : ${gaps} écart(s) sur ${rows.size} lignes${unknown ? `, dont ${unknown} code(s) inconnu(s)` : ''}` };
}

// Régler une ligne d'écart : aligner l'ERP sur le dépôt (mouvement d'inventaire tracé) ou garder l'ERP (motif obligatoire).
// L'alignement applique l'écart constaté au moment de l'import (dépôt − ERP), sur l'emplacement principal du dépôt.
export async function resolveCountLine(db: pg.PoolClient, countNumber: string, lineId: string, action: 'align' | 'keep', note: string | null) {
  const l = (await db.query<{ id: string; number: string; location_id: string; product_id: string | null; external_code: string | null;
    lot_id: string | null; lot_code: string | null; qty_depot: string; qty_erp: string; resolution: string | null }>(
    `SELECT cl.id, c.number, c.location_id, cl.product_id, cl.external_code, cl.lot_id, cl.lot_code, cl.qty_depot, cl.qty_erp, cl.resolution
     FROM stock_count_lines cl JOIN stock_counts c ON c.id = cl.count_id WHERE c.number = $1 AND cl.id = $2 FOR UPDATE OF cl`,
    [countNumber, lineId])).rows[0];
  if (!l) throw new HttpError(404, 'Ligne de rapprochement inconnue');
  if (l.resolution) throw new HttpError(409, 'Cet écart est déjà réglé');
  const diff = Number(l.qty_depot) - Number(l.qty_erp);
  if (diff === 0) throw new HttpError(409, 'Pas d\'écart sur cette ligne');
  if (action === 'keep' && (!note || note.trim().length < 3)) throw new HttpError(400, "Garder le stock de l'ERP demande un motif");
  if (action === 'align') {
    if (!l.product_id) throw new HttpError(409, `Code ${l.external_code} inconnu : créez la correspondance d'article avant d'aligner`);
    const lot = l.lot_id ?? (l.lot_code ? await ensureLot(db, l.product_id, l.lot_code) : null);
    const reason = `Rapprochement ${l.number} : aligné sur le dépôt${note ? ` (${note.trim()})` : ''}`;
    if (diff > 0) {
      await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, source_type, source_id, created_by)
                      VALUES (app_brand(), $1, $2, $3, $4, 'adjustment', $5, 'stock_count', $6, app_user())`,
        [l.product_id, l.location_id, lot, diff, reason, l.id]);
    } else {
      await removeStock(db, { productId: l.product_id, locationId: l.location_id, lotId: lot, qty: -diff, kind: 'adjustment', reason,
        sourceType: 'stock_count', sourceId: l.id });
    }
  }
  await db.query(`UPDATE stock_count_lines SET resolution = $2, note = $3, resolved_at = now(), resolved_by = app_user() WHERE id = $1`,
    [l.id, action === 'align' ? 'aligned' : 'kept', note?.trim() || null]);
  await audit(db, 'stock_count', l.id, 'resolve', { action, diff, note });
}

// ---------------------------------------------------------------- Passage complet d'un connecteur

export async function messageSummary(ctx: Context, messageId: string) {
  return withContext(ctx, async (db) => {
    const m = (await db.query(
      `SELECT m.id, m.direction, m.kind, m.file_name, m.external_ref, m.status::text AS status, m.detail, m.created_at, m.processed_at,
              l.code AS location
       FROM integration_messages m LEFT JOIN locations l ON l.id = m.location_id WHERE m.id = $1`, [messageId])).rows[0];
    if (!m) throw new HttpError(404, 'Fichier inconnu');
    const items = (await db.query(
      `SELECT item_key AS key, line_nos, status::text AS status, detail, attempts, updated_at
       FROM integration_message_items WHERE message_id = $1 ORDER BY line_nos[1] NULLS FIRST, item_key`, [messageId])).rows;
    return { ...m, items };
  });
}

// Un passage : envoyer les ordres en attente, lire les fichiers retour, les traiter, les archiver.
// Un fichier refusé (même nom, autre contenu) reste dans le dossier retour et l'erreur est notée sur le connecteur.
export async function runConnector(ctx: Context, locationId: string) {
  const errors: string[] = [];
  const pushed = await pushPending(ctx, locationId).catch((e) => { errors.push(errText(e)); return { sent: [], failed: [] }; });
  if (pushed.failed.length) errors.push(`Envoi en échec : ${pushed.failed.join(', ')}`);
  const received: { file: string; status: string }[] = [];
  const c = await withContext(ctx, (db) => loadConnector(db, locationId));
  if (c.transport !== 'manual') {
    try {
      const transport = transportFor(c.transport, c.settings, c.secret_ref);
      for (const name of await transport.list()) {
        try {
          const r = await ingestFile(ctx, locationId, name, await transport.get(name));
          await transport.archive(name);
          received.push({ file: name, status: r.status });
        } catch (e) {
          errors.push(`${name} : ${errText(e)}`);
        }
      }
    } catch (e) {
      errors.push(errText(e));
    }
  }
  await withContext(ctx, (db) => db.query('UPDATE warehouse_connectors SET last_run_at = now(), last_error = $2 WHERE location_id = $1',
    [locationId, errors.length ? errors.join(' | ').slice(0, 2000) : null]));
  return { sent: pushed.sent, received, errors };
}

// Planificateur : lance les connecteurs dont l'heure est venue, toutes marques confondues, chacun dans le contexte de sa marque.
export async function runDueConnectors() {
  const client = await getPool().connect();
  let due: { brand_id: string; location_id: string }[];
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.scheduler', 'on', true)`);
    due = (await client.query<{ brand_id: string; location_id: string }>(
      `SELECT brand_id, location_id FROM warehouse_connectors
       WHERE active AND transport <> 'manual' AND (last_run_at IS NULL OR last_run_at <= now() - make_interval(mins => every_minutes))`)).rows;
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
  const out = [];
  for (const d of due) out.push({ ...d, ...(await runConnector({ brandId: d.brand_id }, d.location_id)) });
  return out;
}
