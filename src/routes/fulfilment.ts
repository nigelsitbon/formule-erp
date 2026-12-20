import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { audit, invoiceDetail, lineAmount, lockOrder, num, orderDetail, orderShare, reserve, round2, vatByRate } from './sales.js';
import { idempotent } from '../idempotency.js';
import { childLocation, removeStock, transfer } from '../stock.js';

// Après la commande : acompte, expédition en deux temps, facture.
//
// 1. Acompte : si les conditions de paiement demandent un paiement avant enlèvement (export), aucun bon de livraison
//    ne peut être préparé tant qu'il n'est pas reçu. La direction ou la compta peut lever le blocage, avec un motif.
// 2. Bon de livraison « à préparer » : le stock réservé est attaché au BL, envoyé au dépôt.
// 3. Confirmation du dépôt : les quantités réellement parties. Une ligne absente de la confirmation compte zéro,
//    l'écart reste écrit sur le BL et la quantité revient en reliquat sur la commande. Rien n'est ignoré en silence.
//    Le stock non parti est traité selon la cause : resté en rayon, mis de côté « écarts à vérifier » (par défaut),
//    introuvable (sortie de stock), abîmé (emplacement défectueux). Un écart mis de côté se règle ensuite.
// 4. Facture d'acompte (si demandée) : une ligne par taux de TVA, payée par l'acompte reçu.
// 5. Facture : tout ce qui est parti et pas encore facturé, acomptes facturés déduits, échéances selon les conditions.
//
// Toute opération qui crée du stock, de l'argent ou une pièce accepte l'en-tête Idempotency-Key (src/idempotency.ts).

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
type GapAction = 'kept' | 'quarantine' | 'missing' | 'damaged';

// Ce que devient la quantité non partie d'une ligne de BL. Chaque cas laisse une trace dans le journal de stock
// (source_type = 'shipment_gap', source_id = la ligne de BL), jamais une correction silencieuse.
async function applyGap(db: pg.PoolClient, l: { number: string; lineId: string; productId: string; warehouseId: string; lotId: string | null },
  action: GapAction, qty: number, reason: string) {
  const why = `Écart ${l.number} : ${reason}`;
  if (action === 'kept') return;
  if (action === 'missing') {
    await removeStock(db, { productId: l.productId, locationId: l.warehouseId, lotId: l.lotId, qty, kind: 'adjustment', reason: why,
      sourceType: 'shipment_gap', sourceId: l.lineId });
    return;
  }
  const to = await childLocation(db, l.warehouseId, action === 'damaged' ? 'defective' : 'quarantine');
  await transfer(db, { productId: l.productId, from: l.warehouseId, to, lotId: l.lotId, qty, reason: why, sourceType: 'shipment_gap', sourceId: l.lineId });
}

async function prepareShipment(db: pg.PoolClient, o: { id: string; number: string; status: string; location_id: string },
  opts: { lines?: { sku: string; qty: number }[]; carrier?: string; notes?: string }) {
  if (!['confirmed', 'in_progress'].includes(o.status)) throw new HttpError(409, 'Seule une commande confirmée peut être expédiée');
  const detail = await orderDetail(db, o.number);
  if (detail.deposit.blocking) {
    throw new HttpError(409, `Acompte non reçu : ${detail.deposit.required.toFixed(2)} € attendus avant enlèvement, ${detail.deposit.received.toFixed(2)} € reçus`);
  }
  await reserve(db, o.id, o.location_id);
  const resv = (await db.query<{ id: string; order_line_id: string; lot_id: string | null; qty: string; sku: string; product_id: string; location_id: string }>(
    `SELECT r.id, r.order_line_id, r.lot_id, r.qty, p.sku, r.product_id, r.location_id FROM stock_reservations r
     JOIN sales_order_lines l ON l.id = r.order_line_id JOIN products p ON p.id = l.product_id
     LEFT JOIN lots lo ON lo.id = r.lot_id
     WHERE l.order_id = $1 AND r.shipment_line_id IS NULL
     ORDER BY l.seq, lo.expires_on NULLS LAST, lo.produced_on NULLS LAST, lo.code NULLS LAST`, [o.id])).rows;
  const wanted = opts.lines ? new Map<string, number>() : null;
  for (const l of opts.lines ?? []) wanted!.set(l.sku, (wanted!.get(l.sku) ?? 0) + l.qty);
  if (wanted) {
    for (const [sku, q] of wanted) {
      const have = resv.filter((r) => r.sku === sku).reduce((s, r) => s + Number(r.qty), 0);
      if (have < q) throw new HttpError(409, `${sku} : ${q} demandé, ${have} disponible pour cette commande`);
    }
  }
  if (!resv.length) throw new HttpError(409, 'Rien à expédier : aucun stock réservé libre pour cette commande');
  const s = (await db.query<{ id: string; number: string }>(
    `INSERT INTO shipments (brand_id, number, order_id, location_id, status, carrier, notes, created_by)
     VALUES (app_brand(), next_number('shipment', 'BL'), $1, $2, 'to_prepare', $3, $4, app_user()) RETURNING id, number`,
    [o.id, o.location_id, opts.carrier ?? null, opts.notes ?? null])).rows[0]!;
  let count = 0;
  for (const r of resv) {
    let take = Number(r.qty);
    if (wanted) {
      const left = wanted.get(r.sku) ?? 0;
      take = Math.min(take, left);
      wanted.set(r.sku, left - take);
    }
    if (take <= 0) continue;
    const sl = (await db.query<{ id: string }>(
      `INSERT INTO shipment_lines (brand_id, shipment_id, order_line_id, lot_id, qty_requested)
       VALUES (app_brand(), $1, $2, $3, $4) RETURNING id`, [s.id, r.order_line_id, r.lot_id, take])).rows[0]!;
    if (take === Number(r.qty)) {
      await db.query('UPDATE stock_reservations SET shipment_line_id = $2 WHERE id = $1', [r.id, sl.id]);
    } else {
      await db.query('UPDATE stock_reservations SET qty = qty - $2 WHERE id = $1', [r.id, take]);
      await db.query(`INSERT INTO stock_reservations (brand_id, order_line_id, product_id, location_id, lot_id, qty, shipment_line_id)
                      VALUES (app_brand(), $1, $2, $3, $4, $5, $6)`, [r.order_line_id, r.product_id, r.location_id, r.lot_id, take, sl.id]);
    }
    count++;
  }
  if (!count) throw new HttpError(409, 'Rien à expédier');
  await audit(db, 'shipment', s.id, 'prepare', { order: o.number }, undefined, 'to_prepare');
  return s;
}

// Le dépôt a servi d'autres lots que celui réservé (cas Le Roy) : le stock sort des lots réellement partis, et la ligne
// de BL garde la trace des lots pour un éventuel rappel. Lot inconnu de l'ERP ou sans stock suffisant : la sortie se fait
// sur le lot réservé, avec une note ; l'expédition n'est pas bloquée et le rapprochement de stock corrigera.
async function shipActualLots(db: pg.PoolClient, l: { lineId: string; productId: string; locationId: string; reservedLot: string | null; shipmentId: string },
  actual: { lot: string | null; qty: number }[]) {
  const move = (lotId: string | null, qty: number) => removeStock(db, { productId: l.productId, locationId: l.locationId, lotId, qty, kind: 'shipment',
    sourceType: 'shipment', sourceId: l.shipmentId });
  for (const a of actual) {
    if (a.qty <= 0) continue;
    const lotId = a.lot ? (await db.query<{ id: string }>('SELECT id FROM lots WHERE product_id = $1 AND code = $2', [l.productId, a.lot])).rows[0]?.id ?? null : null;
    let used = lotId ?? l.reservedLot;
    let note: string | null = null;
    if (a.lot && !lotId) note = `Lot ${a.lot} inconnu de l'ERP : sorti sur le lot réservé`;
    if (lotId && lotId !== l.reservedLot) {
      // Essai sur le lot annoncé, dans un point de reprise : s'il manque de stock (ou bouscule un autre BL), on revient en arrière.
      await db.query('SAVEPOINT actual_lot');
      try {
        await move(lotId, a.qty);
        await db.query('RELEASE SAVEPOINT actual_lot');
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        await db.query('ROLLBACK TO SAVEPOINT actual_lot');
        used = l.reservedLot;
        note = `Lot ${a.lot} sans stock suffisant dans l'ERP : sorti sur le lot réservé`;
        await move(used, a.qty);
      }
    } else {
      await move(used, a.qty);
    }
    await db.query(`INSERT INTO shipment_line_lots (brand_id, shipment_line_id, lot_id, lot_code, qty, note) VALUES (app_brand(), $1, $2, $3, $4, $5)`,
      [l.lineId, used, a.lot, a.qty, note]);
  }
}

export const confirmInput = z.object({
  // Sans lignes : tout ce qui était demandé est parti. Avec lignes : ce que le dépôt a confirmé, le reste compte zéro.
  // action : ce qu'on fait du non-parti (voir migration 0018). Par défaut « à vérifier » : on ne promet pas un stock douteux.
  lines: z.array(z.object({ sku: z.string().min(1), lot: z.string().optional(), qty: num.refine((x) => x >= 0), reason: z.string().optional(),
    action: z.enum(['kept', 'quarantine', 'missing', 'damaged']).optional() })).optional(),
  shippedOn: day.optional(),
  carrier: z.string().optional(),
  tracking: z.string().optional(),
});

// actualLots (fichier du dépôt quand c'est lui qui choisit le lot) : par ligne de BL, les lots réellement partis.
// La quantité partie de la ligne doit être leur somme ; le stock sort de ces lots (voir shipActualLots).
export async function confirmShipment(db: pg.PoolClient, number: string, b: z.infer<typeof confirmInput>,
  actualLots?: Map<string, { lot: string | null; qty: number }[]>) {
  const s = (await db.query<{ id: string; status: string; order_id: string; location_id: string }>(
    'SELECT id, status, order_id, location_id FROM shipments WHERE number = $1 FOR UPDATE', [number])).rows[0];
  if (!s) throw new HttpError(404, `Bon de livraison inconnu : ${number}`);
  if (s.status !== 'to_prepare') throw new HttpError(409, s.status === 'shipped' ? `${number} est déjà parti` : `${number} est annulé`);
  const o = (await db.query<{ number: string; status: string }>('SELECT number, status::text AS status FROM sales_orders WHERE id = $1 FOR UPDATE', [s.order_id])).rows[0]!;
  const lines = (await db.query<{ id: string; order_line_id: string; product_id: string; lot_id: string | null; lot: string | null; sku: string; qty_requested: string }>(
    `SELECT sl.id, sl.order_line_id, ol.product_id, sl.lot_id, lo.code AS lot, p.sku, sl.qty_requested
     FROM shipment_lines sl JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products p ON p.id = ol.product_id
     LEFT JOIN lots lo ON lo.id = sl.lot_id WHERE sl.shipment_id = $1
     ORDER BY ol.seq, lo.expires_on NULLS LAST, lo.code NULLS LAST`, [s.id])).rows;

  const served = new Map<string, { qty: number; reason?: string; action?: GapAction }>();
  if (!b.lines) for (const l of lines) served.set(l.id, { qty: Number(l.qty_requested) });
  else {
    for (const want of b.lines) {
      const candidates = lines.filter((l) => l.sku === want.sku && (want.lot === undefined || want.lot === '' || l.lot === want.lot));
      if (!candidates.length) throw new HttpError(400, `${want.sku}${want.lot ? ` lot ${want.lot}` : ''} n'est pas sur ce bon de livraison`);
      let left = want.qty;
      for (const l of candidates) {
        const already = served.get(l.id)?.qty ?? 0;
        const take = Math.min(left, Number(l.qty_requested) - already);
        served.set(l.id, { qty: already + take, reason: want.reason ?? served.get(l.id)?.reason, action: want.action ?? served.get(l.id)?.action });
        left -= take;
      }
      if (left > 0.00001) throw new HttpError(400, `${want.sku} : plus que la quantité demandée sur le bon (${want.qty} confirmé)`);
    }
  }

  const gaps: { sku: string; lot: string | null; requested: number; shipped: number; reason: string; action: GapAction }[] = [];
  for (const l of lines) {
    const got = served.get(l.id);
    const shipped = got?.qty ?? 0;
    const requested = Number(l.qty_requested);
    const gap = requested - shipped;
    const reason = gap > 0 ? (got?.reason?.trim() || (got ? 'Quantité partielle confirmée par le dépôt' : 'Absent de la confirmation du dépôt')) : null;
    const action: GapAction | null = gap > 0 ? (got?.action ?? 'quarantine') : null;
    if (reason && action) gaps.push({ sku: l.sku, lot: l.lot, requested, shipped, reason, action });
    await db.query('UPDATE shipment_lines SET qty_shipped = $2, gap_reason = $3, gap_action = $4 WHERE id = $1', [l.id, shipped, reason, action]);
    // La réservation attachée au BL est soldée d'abord : ce qui n'est pas parti redevient du reliquat sur la commande.
    await db.query('DELETE FROM stock_reservations WHERE shipment_line_id = $1', [l.id]);
    if (shipped > 0) {
      const actual = actualLots?.get(l.id);
      if (actual) await shipActualLots(db, { lineId: l.id, productId: l.product_id, locationId: s.location_id, reservedLot: l.lot_id, shipmentId: s.id }, actual);
      else await removeStock(db, { productId: l.product_id, locationId: s.location_id, lotId: l.lot_id, qty: shipped, kind: 'shipment',
        sourceType: 'shipment', sourceId: s.id });
      await db.query('UPDATE sales_order_lines SET qty_shipped = qty_shipped + $2 WHERE id = $1', [l.order_line_id, shipped]);
    }
    if (reason && action) await applyGap(db, { number, lineId: l.id, productId: l.product_id, warehouseId: s.location_id, lotId: l.lot_id }, action, gap, reason);
  }
  await db.query(`UPDATE shipments SET status = 'shipped', shipped_on = COALESCE($2::date, CURRENT_DATE), carrier = COALESCE($3, carrier),
                  tracking = COALESCE($4, tracking), confirmed_at = now(), confirmed_by = app_user() WHERE id = $1`,
    [s.id, b.shippedOn ?? null, b.carrier ?? null, b.tracking ?? null]);
  const st = (await db.query<{ open: string; shipped: string }>(
    `SELECT COUNT(*) FILTER (WHERE qty > qty_shipped + qty_cancelled) AS open, COALESCE(SUM(qty_shipped), 0) AS shipped
     FROM sales_order_lines WHERE order_id = $1`, [s.order_id])).rows[0]!;
  const status = Number(st.open) ? (Number(st.shipped) > 0 ? 'in_progress' : 'confirmed') : 'closed';
  await db.query('UPDATE sales_orders SET status = $2 WHERE id = $1', [s.order_id, status]);
  await audit(db, 'shipment', s.id, 'ship', { order: o.number, gaps }, 'to_prepare', 'shipped');
  if (o.status !== status) await audit(db, 'sales_order', s.order_id, 'status', undefined, o.status, status);
  return o.number;
}

async function shipmentDetail(db: pg.PoolClient, number: string) {
  const s = (await db.query(
    `SELECT s.id, s.number, s.status, s.created_at, s.shipped_on, s.carrier, s.tracking, s.notes, s.confirmed_at,
            o.number AS order_number, o.external_ref AS order_ref, o.ordered_on AS order_date, o.shipping_address,
            p.code AS customer, p.name AS customer_name, p.country AS customer_country,
            l.code AS location, l.name AS location_name, u.name AS created_by
     FROM shipments s JOIN sales_orders o ON o.id = s.order_id JOIN parties p ON p.id = o.party_id
     JOIN locations l ON l.id = s.location_id LEFT JOIN users u ON u.id = s.created_by WHERE s.number = $1`, [number])).rows[0];
  if (!s) throw new HttpError(404, `Bon de livraison inconnu : ${number}`);
  const parcels = (await db.query(`SELECT carrier, tracking, weight_kg, cod_amount FROM shipment_parcels WHERE shipment_id = $1 ORDER BY created_at`, [s.id])).rows;
  const lines = (await db.query(
    `SELECT p.sku, p.name, p.ean, lo.code AS lot, lo.expires_on, sl.qty_requested, sl.qty_shipped, sl.gap_reason,
            (SELECT json_agg(json_build_object('lot', COALESCE(x.lot_code, xl.code), 'qty', x.qty, 'note', x.note) ORDER BY x.created_at)
             FROM shipment_line_lots x LEFT JOIN lots xl ON xl.id = x.lot_id WHERE x.shipment_line_id = sl.id) AS lots_shipped
     FROM shipment_lines sl JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products p ON p.id = ol.product_id
     LEFT JOIN lots lo ON lo.id = sl.lot_id WHERE sl.shipment_id = $1 ORDER BY ol.seq, lo.expires_on NULLS LAST, lo.code`, [s.id])).rows;
  const { id: _id, ...head } = s;
  return { ...head, lines, parcels };
}

export function registerFulfilment(app: FastifyInstance, { ctx, need }: Guards) {
  // Conditions de paiement de la marque, avec leurs échéances.
  app.get('/payment-terms', { preHandler: need('view', 'sales', 'invoicing', 'settings') }, async (req) =>
    withContext(ctx(req), async (db) => termsList(db)));

  // Fiche client côté ventes : conditions de paiement, adresses, n° de TVA.
  app.put('/customers/:code', { preHandler: need('edit', 'sales') }, async (req) => {
    const b = z.object({ paymentTerm: z.string().nullable().optional(), billingAddress: z.string().max(400).nullable().optional(),
      shippingAddress: z.string().max(400).nullable().optional(), vatNumber: z.string().max(20).nullable().optional(),
      email: z.string().email().nullable().optional() }).parse(req.body);
    return withContext(ctx(req), async (db) => {
      const code = (req.params as { code: string }).code;
      const p = (await db.query<{ id: string }>('SELECT id FROM parties WHERE code = $1', [code])).rows[0];
      if (!p) throw new HttpError(404, `Client inconnu : ${code}`);
      let term: string | null | undefined;
      if (b.paymentTerm !== undefined) {
        term = b.paymentTerm ? (await db.query<{ id: string }>('SELECT id FROM payment_terms WHERE code = $1', [b.paymentTerm.toUpperCase()])).rows[0]?.id : null;
        if (b.paymentTerm && !term) throw new HttpError(404, `Conditions de paiement inconnues : ${b.paymentTerm}`);
      }
      const set: [string, unknown][] = [];
      if (term !== undefined) set.push(['payment_term_id', term]);
      if (b.billingAddress !== undefined) set.push(['billing_address', b.billingAddress || null]);
      if (b.shippingAddress !== undefined) set.push(['shipping_address', b.shippingAddress || null]);
      if (b.vatNumber !== undefined) set.push(['vat_number', b.vatNumber || null]);
      if (b.email !== undefined) set.push(['email', b.email || null]);
      if (set.length) {
        await db.query(`UPDATE parties SET ${set.map(([c], i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [p.id, ...set.map(([, v]) => v)]);
        await audit(db, 'party', p.id, 'update', Object.fromEntries(set.map(([c]) => [c, true])));
      }
      return (await db.query(
        `SELECT p.code, p.name, p.country, t.code AS payment_term, p.billing_address, p.shipping_address, p.vat_number, p.email
         FROM parties p LEFT JOIN payment_terms t ON t.id = p.payment_term_id WHERE p.id = $1`, [p.id])).rows[0];
    });
  });

  // Acompte reçu sur une commande (avant facture). Il sera déduit de la première facture.
  app.post('/orders/:number/deposits', { preHandler: need('edit', 'invoicing') }, async (req, reply) => {
    const b = z.object({ amount: num.refine((x) => x > 0), receivedOn: day.optional(), method: z.string().optional(), bankRef: z.string().optional() }).parse(req.body);
    return idempotent(req, reply, ctx(req), 201, async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (['closed', 'cancelled'].includes(o.status)) throw new HttpError(409, 'Commande soldée : enregistrez le paiement sur sa facture');
      const d = await orderDetail(db, o.number);
      const room = round2(d.total_gross - d.deposit.received);
      if (round2(b.amount) > room) throw new HttpError(400, `Le montant dépasse le total restant de la commande (${room.toFixed(2)} €)`);
      await db.query(
        `INSERT INTO payments (brand_id, party_id, order_id, received_on, amount, method, bank_ref, created_by)
         VALUES (app_brand(), $1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, $6, app_user())`,
        [o.party_id, o.id, b.receivedOn ?? null, round2(b.amount), b.method ?? null, b.bankRef ?? null]);
      // Une facture d'acompte attend ce paiement : il lui est affecté tout de suite.
      for (const f of (await db.query<{ id: string; balance: string }>(
        `SELECT i.id, b.balance FROM invoices i JOIN invoice_balances b ON b.invoice_id = i.id
         WHERE i.order_id = $1 AND i.kind = 'deposit' AND b.balance > 0 ORDER BY i.issued_on, i.number`, [o.id])).rows) {
        await allocateOrderPayments(db, o.id, f.id, Number(f.balance));
      }
      await audit(db, 'sales_order', o.id, 'deposit', { amount: round2(b.amount), method: b.method });
      return orderDetail(db, o.number);
    });
  });

  // Lever le blocage d'acompte (client de confiance, paiement annoncé) : motif obligatoire, journalisé.
  app.post('/orders/:number/deposit-waiver', { preHandler: need('edit', 'invoicing') }, async (req) => {
    const b = z.object({ reason: z.string().trim().min(3, 'motif obligatoire') }).parse(req.body);
    return withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      await db.query('UPDATE sales_orders SET deposit_waived_at = now(), deposit_waived_by = app_user(), deposit_waiver = $2 WHERE id = $1', [o.id, b.reason]);
      await audit(db, 'sales_order', o.id, 'deposit_waiver', { reason: b.reason });
      return orderDetail(db, o.number);
    });
  });

  // Préparer un bon de livraison : le stock réservé est attaché au BL, qui part au dépôt.
  app.post('/orders/:number/shipments', { preHandler: need('edit', 'sales') }, async (req, reply) => {
    const b = z.object({ lines: z.array(z.object({ sku: z.string(), qty: num.refine((x) => x > 0) })).optional(),
      carrier: z.string().optional(), notes: z.string().optional() }).parse(req.body ?? {});
    return idempotent(req, reply, ctx(req), 201, async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      const s = await prepareShipment(db, o, b);
      return { shipment: s.number, order: await orderDetail(db, o.number) };
    });
  });

  app.get('/shipments/:number', { preHandler: need('view', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => shipmentDetail(db, (req.params as { number: string }).number)));

  // Le dépôt confirme ce qui est parti (à l'écran, ou demain par le fichier retour du logisticien).
  app.post('/shipments/:number/confirm', { preHandler: need('edit', 'sales') }, async (req, reply) => {
    const b = confirmInput.parse(req.body ?? {});
    return idempotent(req, reply, ctx(req), 200, async (db) => orderDetail(db, await confirmShipment(db, (req.params as { number: string }).number, b)));
  });

  // Annuler un BL pas encore parti : le stock reste réservé pour la commande.
  app.post('/shipments/:number/cancel', { preHandler: need('edit', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => {
      const number = (req.params as { number: string }).number;
      const s = (await db.query<{ id: string; status: string; order_id: string }>('SELECT id, status, order_id FROM shipments WHERE number = $1 FOR UPDATE', [number])).rows[0];
      if (!s) throw new HttpError(404, `Bon de livraison inconnu : ${number}`);
      if (s.status !== 'to_prepare') throw new HttpError(409, 'Seul un bon en préparation peut être annulé');
      await db.query('UPDATE stock_reservations SET shipment_line_id = NULL WHERE shipment_line_id IN (SELECT id FROM shipment_lines WHERE shipment_id = $1)', [s.id]);
      await db.query('UPDATE shipment_lines SET qty_shipped = 0 WHERE shipment_id = $1', [s.id]);
      await db.query(`UPDATE shipments SET status = 'cancelled' WHERE id = $1`, [s.id]);
      await audit(db, 'shipment', s.id, 'cancel', undefined, 'to_prepare', 'cancelled');
      const o = (await db.query<{ number: string }>('SELECT number FROM sales_orders WHERE id = $1', [s.order_id])).rows[0]!;
      return orderDetail(db, o.number);
    }));

  // Expédier d'un coup (préparé et parti), pour une marque qui expédie elle-même.
  app.post('/orders/:number/ship', { preHandler: need('edit', 'sales') }, async (req, reply) => {
    const b = z.object({ lines: z.array(z.object({ sku: z.string(), qty: num.refine((x) => x > 0) })).optional(),
      shippedOn: day.optional(), carrier: z.string().optional(), tracking: z.string().optional() }).parse(req.body ?? {});
    return idempotent(req, reply, ctx(req), 201, async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      const s = await prepareShipment(db, o, { lines: b.lines, carrier: b.carrier });
      await confirmShipment(db, s.number, { shippedOn: b.shippedOn, tracking: b.tracking });
      return orderDetail(db, o.number);
    });
  });

  // Facture d'acompte : une part de la commande (par défaut la part « avant enlèvement » des conditions), une ligne par taux de TVA.
  // Elle prend le numéro suivant de la série des factures (FA), comme toute facture. L'acompte déjà reçu sur la commande lui est affecté.
  app.post('/orders/:number/deposit-invoice', { preHandler: need('edit', 'invoicing') }, async (req, reply) => {
    const b = z.object({ percent: num.refine((x) => x > 0 && x <= 100, 'pourcentage entre 0 et 100').optional() }).parse(req.body ?? {});
    return idempotent(req, reply, ctx(req), 201, async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (!['confirmed', 'in_progress'].includes(o.status)) throw new HttpError(409, 'Une facture d\'acompte se fait sur une commande confirmée et pas encore soldée');
      const head = (await db.query<{ pct: string | null; external_ref: string | null; goods: string }>(
        `SELECT (SELECT SUM(i.percent) FROM payment_term_installments i WHERE i.term_id = o.payment_term_id AND i.before_shipment) AS pct,
                o.external_ref, (SELECT COUNT(*) FROM invoices v WHERE v.order_id = o.id AND v.kind = 'invoice') AS goods
         FROM sales_orders o WHERE o.id = $1`, [o.id])).rows[0]!;
      if (Number(head.goods) > 0) throw new HttpError(409, 'La commande est déjà facturée en partie : l\'acompte se facture avant la première livraison');
      const percent = b.percent ?? Number(head.pct ?? 0);
      if (!percent) throw new HttpError(400, 'Ces conditions de paiement ne prévoient pas d\'acompte : précisez le pourcentage');
      const share = await orderShare(db, o.id, percent);
      if (share.net <= 0) throw new HttpError(409, 'Commande sans montant : rien à facturer en acompte');
      // Jamais plus que la commande, taux par taux, en comptant les acomptes déjà facturés.
      const whole = await orderShare(db, o.id, 100);
      const done = new Map((await db.query<{ rate: string; base: string }>(
        `SELECT il.vat_rate AS rate, SUM(il.amount_net) AS base FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
         WHERE i.order_id = $1 AND i.kind = 'deposit' GROUP BY il.vat_rate`, [o.id])).rows.map((r) => [Number(r.rate), Number(r.base)]));
      for (const r of share.rates) {
        const max = whole.rates.find((w) => w.rate === r.rate)?.base ?? 0;
        if (round2((done.get(r.rate) ?? 0) + r.base) > max) throw new HttpError(409, 'Les acomptes facturés dépasseraient le montant de la commande');
      }
      const label = `Acompte de ${percent.toLocaleString('fr-FR')} % sur la commande ${o.number}${head.external_ref ? ` (votre réf. ${head.external_ref})` : ''}`;
      const inv = (await db.query<{ id: string; number: string }>(
        `INSERT INTO invoices (brand_id, number, kind, party_id, order_id, status, issued_on, due_on, total_net, total_tax, total_gross, created_by)
         VALUES (app_brand(), next_number('invoice', 'FA'), 'deposit', $1, $2, 'issued', CURRENT_DATE, CURRENT_DATE, $3, $4, $5, app_user())
         RETURNING id, number`, [o.party_id, o.id, share.net, share.tax, share.gross])).rows[0]!;
      for (const r of share.rates) {
        await db.query(`INSERT INTO invoice_lines (brand_id, invoice_id, description, qty, unit_price, discount_percent, vat_rate, amount_net)
                        VALUES (app_brand(), $1, $2, 1, $3, 0, $4, $3)`,
          [inv.id, share.rates.length > 1 ? `${label}, TVA ${r.rate} %` : label, r.base, r.rate]);
      }
      await db.query('INSERT INTO invoice_installments (invoice_id, brand_id, seq, due_on, amount) VALUES ($1, app_brand(), 1, CURRENT_DATE, $2)', [inv.id, share.gross]);
      const applied = await allocateOrderPayments(db, o.id, inv.id, share.gross);
      await audit(db, 'invoice', inv.id, 'issue', { order: o.number, kind: 'deposit', percent, total_gross: share.gross, deposit_applied: applied });
      return invoiceDetail(db, inv.number);
    });
  });

  // Facturer : tout ce qui est parti et pas encore facturé, au prix de la commande.
  // Les factures d'acompte sont déduites (lignes négatives, par taux) ; les acomptes reçus sans facture d'acompte sont affectés d'office.
  // Tout est calculé avant d'écrire : la facture est insérée une seule fois, complète, puis la base la fige.
  app.post('/orders/:number/invoice', { preHandler: need('edit', 'invoicing') }, async (req, reply) =>
    idempotent(req, reply, ctx(req), 201, async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      const goods = (await db.query<{ id: string; product_id: string; qty_shipped: string; unit_price: string; discount_percent: string; vat_rate: string }>(
        `SELECT sl.id, ol.product_id, sl.qty_shipped, ol.unit_price, ol.discount_percent, ol.vat_rate
         FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id JOIN sales_order_lines ol ON ol.id = sl.order_line_id
         WHERE s.order_id = $1 AND s.status = 'shipped' AND sl.qty_shipped > 0
           AND NOT EXISTS (SELECT 1 FROM invoice_lines il WHERE il.shipment_line_id = sl.id)
         ORDER BY ol.seq`, [o.id])).rows;
      if (!goods.length) throw new HttpError(409, 'Rien à facturer : aucun envoi parti en attente de facture');
      type Line = { shipmentLineId: string | null; productId: string | null; description: string | null; qty: number; unitPrice: number;
        discount: number; rate: number; amount: number; depositLineId: string | null };
      const out: Line[] = goods.map((l) => ({ shipmentLineId: l.id, productId: l.product_id, description: null, qty: Number(l.qty_shipped),
        unitPrice: Number(l.unit_price), discount: Number(l.discount_percent), rate: Number(l.vat_rate),
        amount: lineAmount(Number(l.qty_shipped), Number(l.unit_price), Number(l.discount_percent)), depositLineId: null }));

      // Acomptes facturés et pas encore déduits : déduits taux par taux, jamais plus que la marchandise de cette facture.
      const base = new Map<number, number>();
      for (const l of out) base.set(l.rate, round2((base.get(l.rate) ?? 0) + l.amount));
      const deposits = (await db.query<{ id: string; number: string; issued_on: string; rate: string; left: string }>(
        `SELECT dl.id, d.number, d.issued_on::text, dl.vat_rate AS rate,
                dl.amount_net + COALESCE((SELECT SUM(x.amount_net) FROM invoice_lines x WHERE x.deposit_line_id = dl.id), 0) AS left
         FROM invoice_lines dl JOIN invoices d ON d.id = dl.invoice_id
         WHERE d.order_id = $1 AND d.kind = 'deposit' ORDER BY d.issued_on, d.number`, [o.id])).rows;
      for (const d of deposits) {
        const room = base.get(Number(d.rate)) ?? 0;
        const take = round2(Math.min(Number(d.left), room));
        if (take <= 0) continue;
        base.set(Number(d.rate), round2(room - take));
        out.push({ shipmentLineId: null, productId: null, description: `Acompte déduit, facture ${d.number} du ${d.issued_on.split('-').reverse().join('/')}`,
          qty: 1, unitPrice: -take, discount: 0, rate: Number(d.rate), amount: -take, depositLineId: d.id });
      }
      const deducted = out.some((l) => l.depositLineId);
      const t = vatByRate(out.map((l) => ({ rate: l.rate, amount: l.amount })));

      // Échéances : conditions de la commande, sinon du client, sinon 30 jours date de facture.
      // Si un acompte facturé est déduit, les échéances « avant enlèvement » sont déjà couvertes : on répartit le reste.
      const terms = (await db.query<{ percent: string; due_on: string; before: boolean }>(
        `SELECT i.percent, i.before_shipment AS before, (CASE i.basis
                  WHEN 'order' THEN o.ordered_on + i.days
                  WHEN 'end_of_month' THEN (date_trunc('month', CURRENT_DATE + i.days) + interval '1 month - 1 day')::date
                  ELSE CURRENT_DATE + i.days END)::text AS due_on
         FROM sales_orders o JOIN parties p ON p.id = o.party_id
         JOIN payment_term_installments i ON i.term_id = COALESCE(o.payment_term_id, p.payment_term_id)
         WHERE o.id = $1 ORDER BY i.seq`, [o.id])).rows.filter((x) => !(deducted && x.before));
      const today = (await db.query<{ d: string; d30: string }>(`SELECT CURRENT_DATE::text AS d, (CURRENT_DATE + 30)::text AS d30`)).rows[0]!;
      const plan = terms.length ? terms : [{ percent: '100', due_on: deducted ? today.d : today.d30, before: false }];
      const totalPct = plan.reduce((s, x) => s + Number(x.percent), 0);
      const installments: { due_on: string; amount: number }[] = [];
      if (t.gross > 0) {
        let left = t.gross;
        for (const [k, x] of plan.entries()) {
          const amount = k === plan.length - 1 ? round2(left) : round2(t.gross * Number(x.percent) / totalPct);
          left = round2(left - amount);
          installments.push({ due_on: x.due_on, amount });
        }
      }
      const due = installments.length ? installments.map((i) => i.due_on).sort().at(-1)! : today.d;

      const inv = (await db.query<{ id: string; number: string }>(
        `INSERT INTO invoices (brand_id, number, kind, party_id, order_id, status, issued_on, due_on, total_net, total_tax, total_gross, created_by)
         VALUES (app_brand(), next_number('invoice', 'FA'), 'invoice', $1, $2, 'issued', CURRENT_DATE, $3, $4, $5, $6, app_user()) RETURNING id, number`,
        [o.party_id, o.id, due, t.net, t.tax, t.gross])).rows[0]!;
      for (const l of out) {
        await db.query(`INSERT INTO invoice_lines (brand_id, invoice_id, shipment_line_id, product_id, description, qty, unit_price, discount_percent, vat_rate, amount_net, deposit_line_id)
                        VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [inv.id, l.shipmentLineId, l.productId, l.description, l.qty, l.unitPrice, l.discount, l.rate, l.amount, l.depositLineId]);
      }
      for (const [k, i] of installments.entries()) {
        await db.query('INSERT INTO invoice_installments (invoice_id, brand_id, seq, due_on, amount) VALUES ($1, app_brand(), $2, $3, $4)', [inv.id, k + 1, i.due_on, i.amount]);
      }
      const applied = await allocateOrderPayments(db, o.id, inv.id, t.gross);
      await audit(db, 'invoice', inv.id, 'issue', { order: o.number, total_net: t.net, deposit_deducted: round2(-out.filter((l) => l.depositLineId).reduce((s, l) => s + l.amount, 0)), deposit_applied: applied });
      return invoiceDetail(db, inv.number);
    }));

  // ---------------------------------------------------------------- Écarts au dépôt
  // Écarts mis de côté (« à vérifier ») et pas encore réglés.
  app.get('/stock/gaps', { preHandler: need('view', 'stock', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => (await db.query(
      `SELECT s.number AS shipment, o.number AS order_number, p.code AS customer, p.name AS customer_name, pr.sku, pr.name, lo.code AS lot,
              sl.qty_requested - sl.qty_shipped AS qty, sl.gap_reason AS reason, s.confirmed_at, l.code AS location
       FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id JOIN sales_orders o ON o.id = s.order_id JOIN parties p ON p.id = o.party_id
       JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products pr ON pr.id = ol.product_id
       LEFT JOIN lots lo ON lo.id = sl.lot_id JOIN locations l ON l.id = s.location_id
       WHERE sl.gap_action = 'quarantine' AND sl.gap_resolved_at IS NULL ORDER BY s.confirmed_at, s.number, pr.sku`)).rows));

  // Régler un écart mis de côté : retrouvé (remis en rayon), introuvable (sortie de stock), abîmé (défectueux). On peut répartir.
  app.post('/shipments/:number/gaps', { preHandler: need('edit', 'stock', 'sales') }, async (req, reply) => {
    const b = z.object({ sku: z.string().min(1), lot: z.string().optional(),
      found: num.refine((x) => x >= 0).default(0), missing: num.refine((x) => x >= 0).default(0), damaged: num.refine((x) => x >= 0).default(0),
      note: z.string().trim().optional() })
      .refine((x) => x.missing === 0 || (x.note ?? '').length >= 3, { message: 'Un manquant demande un motif (inventaire, réclamation au dépôt…)' })
      .parse(req.body);
    const number = (req.params as { number: string }).number;
    return idempotent(req, reply, ctx(req), 200, async (db) => {
      const sl = (await db.query<{ id: string; product_id: string; lot_id: string | null; location_id: string; gap: string; order_number: string }>(
        `SELECT sl.id, ol.product_id, sl.lot_id, s.location_id, sl.qty_requested - sl.qty_shipped AS gap, o.number AS order_number
         FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id JOIN sales_orders o ON o.id = s.order_id
         JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products p ON p.id = ol.product_id LEFT JOIN lots lo ON lo.id = sl.lot_id
         WHERE s.number = $1 AND p.sku = $2 AND ($3::text IS NULL OR lo.code = $3) AND sl.gap_action = 'quarantine' AND sl.gap_resolved_at IS NULL
         ORDER BY lo.code LIMIT 1 FOR UPDATE OF sl`, [number, b.sku, b.lot || null])).rows[0];
      if (!sl) throw new HttpError(404, `Aucun écart à régler pour ${b.sku}${b.lot ? ` lot ${b.lot}` : ''} sur ${number}`);
      const gap = Number(sl.gap);
      if (Math.abs(b.found + b.missing + b.damaged - gap) > 1e-9) throw new HttpError(400, `L'écart porte sur ${gap} : répartissez exactement cette quantité`);
      const q = await childLocation(db, sl.location_id, 'quarantine');
      const why = `Écart ${number} réglé${b.note ? ` : ${b.note}` : ''}`;
      const src = { sourceType: 'shipment_gap', sourceId: sl.id };
      if (b.found > 0) await transfer(db, { productId: sl.product_id, from: q, to: sl.location_id, lotId: sl.lot_id, qty: b.found, reason: why, ...src });
      if (b.damaged > 0) await transfer(db, { productId: sl.product_id, from: q, to: await childLocation(db, sl.location_id, 'defective'), lotId: sl.lot_id, qty: b.damaged, reason: why, ...src });
      if (b.missing > 0) await removeStock(db, { productId: sl.product_id, locationId: q, lotId: sl.lot_id, qty: b.missing, kind: 'adjustment', reason: why, ...src });
      const resolution = { found: b.found, missing: b.missing, damaged: b.damaged };
      await db.query('UPDATE shipment_lines SET gap_resolution = $2, gap_resolved_at = now(), gap_resolved_by = app_user(), gap_note = $3 WHERE id = $1',
        [sl.id, JSON.stringify(resolution), b.note || null]);
      await audit(db, 'shipment_line', sl.id, 'gap_resolved', { shipment: number, sku: b.sku, ...resolution, note: b.note });
      return orderDetail(db, sl.order_number);
    });
  });

  // ---------------------------------------------------------------- Conditions de paiement (écran Paramètres)
  const installment = z.object({
    percent: num.refine((x) => x > 0 && x <= 100, 'pourcentage entre 0 et 100'),
    days: z.number().int().min(0).max(365).default(0),
    basis: z.enum(['order', 'invoice', 'end_of_month']).default('invoice'),
    beforeShipment: z.boolean().default(false),
  }).transform((x) => (x.beforeShipment ? { ...x, basis: 'order' as const } : x));
  const installments = z.array(installment).min(1).max(6)
    .refine((xs) => Math.abs(xs.reduce((s, x) => s + x.percent, 0) - 100) < 0.001, 'Les échéances doivent faire 100 %');

  async function termsList(db: pg.PoolClient) {
    return (await db.query(
      `SELECT t.code, t.label, t.active,
              (SELECT COUNT(*) FROM sales_orders o WHERE o.payment_term_id = t.id)::int AS orders,
              (SELECT COUNT(*) FROM parties p WHERE p.payment_term_id = t.id)::int AS customers,
              json_agg(json_build_object('percent', i.percent, 'days', i.days, 'basis', i.basis, 'beforeShipment', i.before_shipment) ORDER BY i.seq) AS installments
       FROM payment_terms t JOIN payment_term_installments i ON i.term_id = t.id GROUP BY t.id ORDER BY t.active DESC, t.code`)).rows;
  }
  async function writeInstallments(db: pg.PoolClient, termId: string, xs: z.infer<typeof installments>) {
    await db.query('DELETE FROM payment_term_installments WHERE term_id = $1', [termId]);
    for (const [k, x] of xs.entries()) {
      await db.query(`INSERT INTO payment_term_installments (term_id, brand_id, seq, percent, days, basis, before_shipment)
                      VALUES ($1, app_brand(), $2, $3, $4, $5, $6)`, [termId, k + 1, x.percent, x.days, x.basis, x.beforeShipment]);
    }
  }

  app.post('/payment-terms', { preHandler: need('edit', 'invoicing', 'settings') }, async (req, reply) => {
    const b = z.object({ code: z.string().trim().min(1).max(12).regex(/^[A-Za-z0-9_-]+$/, 'lettres, chiffres, - et _'),
      label: z.string().trim().min(3).max(120), installments }).parse(req.body);
    const rows = await withContext(ctx(req), async (db) => {
      const t = (await db.query<{ id: string }>(
        `INSERT INTO payment_terms (brand_id, code, label) VALUES (app_brand(), $1, $2) ON CONFLICT (brand_id, code) DO NOTHING RETURNING id`,
        [b.code.toUpperCase(), b.label])).rows[0];
      if (!t) throw new HttpError(409, `Le code ${b.code.toUpperCase()} existe déjà`);
      await writeInstallments(db, t.id, b.installments);
      await audit(db, 'payment_term', t.id, 'create', { code: b.code.toUpperCase(), installments: b.installments });
      return termsList(db);
    });
    return reply.code(201).send(rows);
  });

  // Libellé et retrait toujours modifiables. Les échéances ne changent plus dès qu'une commande les utilise
  // (l'acompte exigé de cette commande changerait sous ses pieds) : on crée une nouvelle condition et on retire l'ancienne.
  app.put('/payment-terms/:code', { preHandler: need('edit', 'invoicing', 'settings') }, async (req) => {
    const b = z.object({ label: z.string().trim().min(3).max(120).optional(), active: z.boolean().optional(), installments: installments.optional() }).parse(req.body);
    return withContext(ctx(req), async (db) => {
      const code = (req.params as { code: string }).code.toUpperCase();
      const t = (await db.query<{ id: string; orders: number }>(
        `SELECT t.id, (SELECT COUNT(*) FROM sales_orders o WHERE o.payment_term_id = t.id)::int AS orders FROM payment_terms t WHERE t.code = $1 FOR UPDATE`, [code])).rows[0];
      if (!t) throw new HttpError(404, `Conditions de paiement inconnues : ${code}`);
      if (b.installments) {
        if (t.orders > 0) throw new HttpError(409, `${code} sert déjà sur ${t.orders} commande${t.orders > 1 ? 's' : ''} : créez une nouvelle condition et retirez celle-ci`);
        await writeInstallments(db, t.id, b.installments);
      }
      if (b.label !== undefined) await db.query('UPDATE payment_terms SET label = $2 WHERE id = $1', [t.id, b.label]);
      if (b.active !== undefined) await db.query('UPDATE payment_terms SET active = $2 WHERE id = $1', [t.id, b.active]);
      await audit(db, 'payment_term', t.id, 'update', b);
      return termsList(db);
    });
  });
}

// Acomptes reçus sur la commande et pas encore affectés : affectés à cette facture, du plus ancien au plus récent.
async function allocateOrderPayments(db: pg.PoolClient, orderId: string, invoiceId: string, gross: number) {
  let due = gross;
  const deposits = (await db.query<{ payment_id: string; unallocated: string }>(
    `SELECT b.payment_id, b.unallocated FROM payment_balances b JOIN payments p ON p.id = b.payment_id
     WHERE b.order_id = $1 AND b.unallocated > 0 ORDER BY p.received_on, p.id`, [orderId])).rows;
  for (const d of deposits) {
    if (due <= 0) break;
    const take = round2(Math.min(due, Number(d.unallocated)));
    await db.query('INSERT INTO payment_allocations (payment_id, brand_id, invoice_id, amount) VALUES ($1, app_brand(), $2, $3)', [d.payment_id, invoiceId, take]);
    due = round2(due - take);
  }
  return round2(gross - due);
}
