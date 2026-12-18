import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { allows } from '../permissions.js';
import { applyFreeGoods, freeGoodsInfo } from '../free-goods.js';
import { lockProduct } from '../stock.js';
import { idempotent } from '../idempotency.js';

// Circuit de vente : devis → commande confirmée (stock réservé par lot, plus ancien lot d'abord)
// → envois partiels (sortie de stock, reliquat) → facture des quantités envoyées → avoir → encaissement.
// Chaque étape écrit son journal d'audit ; un montant n'est jamais saisi deux fois.

export const num = z.union([z.number(), z.string().regex(/^-?\d+([.,]\d+)?$/).transform((s) => Number(s.replace(',', '.')))]);
// Arrondi au centime, demi-centime vers le haut (en valeur absolue), sans l'erreur des flottants :
// 1.005 * 100 vaut 100.49999… en binaire, donc Math.round(1.005 * 100) / 100 donnait 1.00 au lieu de 1.01.
// On repasse par l'écriture décimale (15 chiffres significatifs, la précision sûre d'un double).
export const round2 = (n: number) => {
  if (!Number.isFinite(n)) throw new Error(`Montant invalide : ${n}`);
  const a = Math.abs(n);
  if (a < 0.000001) return 0;
  const cents = Math.round(Number(`${Number(a.toPrecision(15))}e2`));
  return Math.sign(n) * Number(`${cents}e-2`);
};
export const lineAmount = (qty: number, price: number, discount: number) => round2(qty * price * (1 - discount / 100));

const lineInput = z.object({
  sku: z.string().min(1),
  qty: num.refine((x) => x > 0, 'quantité positive'),
  discountPercent: num.refine((x) => x >= 0 && x <= 100).optional(),
  free: z.boolean().optional(),
  unitPrice: num.refine((x) => x >= 0).optional(),
  // Ligne offerte par une règle de gratuité : renvoyée telle quelle par l'écran, elle est recalculée.
  rule: z.string().optional(),
});
const orderInput = z.object({
  customer: z.string().min(1),
  channel: z.string().optional(),
  location: z.string().optional(),
  externalRef: z.string().optional(),
  requestedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().optional(),
  paymentTerm: z.string().optional(),
  shippingAddress: z.string().max(400).optional(),
  lines: z.array(lineInput).min(1, 'au moins une ligne'),
});

// Bases et TVA par taux, arrondies comme sur une facture : TVA = arrondi(base du taux × taux).
export function vatByRate(lines: { rate: number; amount: number }[]) {
  const byRate = new Map<number, number>();
  for (const l of lines) byRate.set(l.rate, round2((byRate.get(l.rate) ?? 0) + l.amount));
  const rates = [...byRate].sort((a, b) => b[0] - a[0]).map(([rate, base]) => ({ rate, base, tax: round2(base * rate / 100) }));
  const net = round2(rates.reduce((s, r) => s + r.base, 0));
  const tax = round2(rates.reduce((s, r) => s + r.tax, 0));
  return { rates, net, tax, gross: round2(net + tax) };
}

export async function audit(db: pg.PoolClient, entity: string, id: string, action: string, data?: unknown, from?: string, to?: string) {
  await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action, from_state, to_state, data)
                  VALUES (app_brand(), app_user(), $1, $2, $3, $4, $5, $6)`,
    [entity, id, action, from ?? null, to ?? null, data === undefined ? null : JSON.stringify(data)]);
}

// TVA du client : France (ou pays non renseigné) 20 %, sinon 0 % (export ou autoliquidation intracommunautaire).
const vatFor = (country: string | null) => (!country || country === 'FR' ? 20 : 0);

async function customer(db: pg.PoolClient, code: string) {
  const c = (await db.query<{ id: string; code: string; name: string; country: string | null; channel_id: string | null; roles: string[]; blocked: boolean;
    payment_term_id: string | null; shipping_address: string | null; billing_address: string | null }>(
    `SELECT id, code, name, country, channel_id, roles::text[] AS roles, blocked, payment_term_id, shipping_address, billing_address
     FROM parties WHERE code = $1`, [code])).rows[0];
  if (!c) throw new HttpError(404, `Client inconnu : ${code}`);
  if (!c.roles.some((r) => r === 'customer' || r === 'distributor')) throw new HttpError(400, `${code} n'est ni client ni distributeur`);
  if (c.blocked) throw new HttpError(409, `${c.name} est bloqué : aucune nouvelle commande`);
  return c;
}

export async function warehouse(db: pg.PoolClient, code?: string) {
  const r = code
    ? (await db.query<{ id: string }>('SELECT id FROM locations WHERE code = $1', [code])).rows[0]
    : (await db.query<{ id: string }>(`SELECT id FROM locations WHERE kind = 'warehouse' ORDER BY code LIMIT 1`)).rows[0];
  if (!r) throw new HttpError(400, code ? `Entrepôt inconnu : ${code}` : 'Aucun entrepôt : créez-en un ou importez votre stock');
  return r.id;
}

async function channelFor(db: pg.PoolClient, code: string | undefined, fallback: string | null) {
  if (code) {
    const r = (await db.query<{ id: string }>('SELECT id FROM channels WHERE code = $1', [code.toUpperCase()])).rows[0];
    if (!r) throw new HttpError(404, `Canal inconnu : ${code}`);
    return r.id;
  }
  if (fallback) return fallback;
  const r = (await db.query<{ id: string }>(`SELECT id FROM channels ORDER BY (code = 'FRANCE') DESC, code LIMIT 1`)).rows[0];
  if (!r) throw new HttpError(400, 'Aucun canal de vente');
  return r.id;
}

async function termFor(db: pg.PoolClient, code: string | undefined, fallback: string | null) {
  if (!code) return fallback;
  const r = (await db.query<{ id: string; active: boolean }>('SELECT id, active FROM payment_terms WHERE code = $1', [code.toUpperCase()])).rows[0];
  if (!r) throw new HttpError(404, `Conditions de paiement inconnues : ${code}`);
  if (!r.active) throw new HttpError(409, `Les conditions ${code.toUpperCase()} sont retirées : choisissez-en d'autres`);
  return r.id;
}

// Écrit les lignes d'une commande en brouillon (devis), prix pris dans le tarif du canal.
async function writeLines(db: pg.PoolClient, orderId: string, channelId: string, vat: number, lines: z.infer<typeof lineInput>[], canSetPrice: boolean) {
  await db.query('DELETE FROM sales_order_lines WHERE order_id = $1', [orderId]);
  let seq = 0;
  for (const l of lines.filter((x) => !x.rule)) {
    const p = (await db.query<{ id: string; name: string; active: boolean }>('SELECT id, name, active FROM products WHERE sku = $1 OR lower(legacy_ref) = lower($1) ORDER BY (sku = $1) DESC LIMIT 1', [l.sku])).rows[0];
    if (!p) throw new HttpError(404, `Article inconnu : ${l.sku}`);
    const listed = (await db.query<{ unit_price: string }>(
      `SELECT unit_price FROM channel_prices WHERE product_id = $1 AND channel_id = $2 AND valid_from <= CURRENT_DATE
       ORDER BY valid_from DESC LIMIT 1`, [p.id, channelId])).rows[0];
    if (l.unitPrice !== undefined && !canSetPrice) throw new HttpError(403, 'Modifier un prix demande le droit de modifier les prix de vente');
    const price = l.unitPrice ?? (listed ? Number(listed.unit_price) : l.free ? 0 : undefined);
    if (price === undefined) throw new HttpError(400, `${l.sku} n'a pas de prix sur ce canal`);
    await db.query(
      `INSERT INTO sales_order_lines (brand_id, order_id, seq, product_id, qty, unit_price, discount_percent, is_free, vat_rate)
       VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8)`,
      [orderId, ++seq, p.id, l.qty, price, l.free ? 100 : (l.discountPercent ?? 0), !!l.free, vat]);
  }
  await applyFreeGoods(db, orderId);
}

export async function lockOrder(db: pg.PoolClient, number: string) {
  const o = (await db.query<{ id: string; status: string; location_id: string; party_id: string; number: string }>(
    'SELECT id, status::text AS status, location_id, party_id, number FROM sales_orders WHERE number = $1 FOR UPDATE', [number])).rows[0];
  if (!o) throw new HttpError(404, `Commande inconnue : ${number}`);
  return o;
}

// Réserve ce qui reste à servir sur chaque ligne, lot le plus ancien d'abord (péremption, puis fabrication).
export async function reserve(db: pg.PoolClient, orderId: string, locationId: string) {
  const lines = (await db.query<{ id: string; product_id: string; todo: string }>(
    `SELECT l.id, l.product_id,
            l.qty - l.qty_shipped - l.qty_cancelled - COALESCE((SELECT SUM(qty) FROM stock_reservations r WHERE r.order_line_id = l.id), 0) AS todo
     FROM sales_order_lines l WHERE l.order_id = $1 ORDER BY l.seq`, [orderId])).rows;
  for (const l of lines) {
    let todo = Number(l.todo);
    if (todo <= 0) continue;
    // Deux commandes ne peuvent pas réserver le même article en même temps.
    await lockProduct(db, l.product_id);
    const lots = (await db.query<{ lot_id: string | null; available: string }>(
      `SELECT a.lot_id, a.available FROM stock_available a LEFT JOIN lots lo ON lo.id = a.lot_id
       WHERE a.product_id = $1 AND a.location_id = $2 AND a.available > 0
       ORDER BY lo.expires_on NULLS LAST, lo.produced_on NULLS LAST, lo.code NULLS LAST`, [l.product_id, locationId])).rows;
    for (const lot of lots) {
      if (todo <= 0) break;
      const take = Math.min(todo, Number(lot.available));
      await db.query(`INSERT INTO stock_reservations (brand_id, order_line_id, product_id, location_id, lot_id, qty)
                      VALUES (app_brand(), $1, $2, $3, $4, $5)`, [l.id, l.product_id, locationId, lot.lot_id, take]);
      todo -= take;
    }
  }
}

// Part d'une commande (en %), découpée par taux de TVA comme une facture : base du taux × % arrondie, puis TVA du taux.
// Sert à la fois au montant d'acompte exigé et à la facture d'acompte : les deux tombent au centime près.
export async function orderShare(db: pg.PoolClient, orderId: string, percent: number) {
  const lines = (await db.query<{ qty: string; unit_price: string; discount_percent: string; vat_rate: string }>(
    'SELECT qty, unit_price, discount_percent, vat_rate FROM sales_order_lines WHERE order_id = $1', [orderId])).rows;
  const whole = vatByRate(lines.map((l) => ({ rate: Number(l.vat_rate), amount: lineAmount(Number(l.qty), Number(l.unit_price), Number(l.discount_percent)) })));
  return vatByRate(whole.rates.map((r) => ({ rate: r.rate, amount: round2(r.base * percent / 100) })));
}

// Acompte attendu avant enlèvement : part « avant expédition » des conditions de paiement de la commande.
// Reçu = acomptes encaissés sur la commande + paiements affectés à ses factures (dont la facture d'acompte).
export async function depositStatus(db: pg.PoolClient, orderId: string) {
  const r = (await db.query<{ pct: string | null; received: string; waived_at: string | null; waiver: string | null; invoiced: string }>(
    `SELECT (SELECT SUM(i.percent) FROM payment_term_installments i WHERE i.term_id = o.payment_term_id AND i.before_shipment) AS pct,
            COALESCE((SELECT SUM(amount) FROM payments p WHERE p.order_id = o.id), 0)
            + COALESCE((SELECT SUM(a.amount) FROM payment_allocations a JOIN invoices i ON i.id = a.invoice_id JOIN payments p ON p.id = a.payment_id
                        WHERE i.order_id = o.id AND p.order_id IS DISTINCT FROM o.id), 0) AS received,
            COALESCE((SELECT SUM(total_gross) FROM invoices i WHERE i.order_id = o.id AND i.kind = 'deposit'), 0) AS invoiced,
            o.deposit_waived_at AS waived_at, o.deposit_waiver AS waiver
     FROM sales_orders o WHERE o.id = $1`, [orderId])).rows[0]!;
  const percent = Number(r.pct ?? 0);
  const required = percent > 0 ? (await orderShare(db, orderId, percent)).gross : 0;
  const received = round2(Number(r.received));
  return { percent, required, received, invoiced: round2(Number(r.invoiced)), missing: Math.max(0, round2(required - received)),
    waived: r.waived_at ? { at: r.waived_at, reason: r.waiver } : null,
    blocking: percent > 0 && received + 0.005 < required && !r.waived_at };
}

export async function orderDetail(db: pg.PoolClient, number: string) {
  const o = (await db.query(
    `SELECT o.id, o.number, o.status::text AS status, o.ordered_on, o.requested_on, o.external_ref, o.notes, o.confirmed_at,
            p.code AS customer, p.name AS customer_name, p.country, c.code AS channel, l.code AS location, u.name AS salesperson, o.location_id,
            o.shipping_address, t.code AS payment_term, t.label AS payment_term_label
     FROM sales_orders o JOIN parties p ON p.id = o.party_id LEFT JOIN channels c ON c.id = o.channel_id
     LEFT JOIN locations l ON l.id = o.location_id LEFT JOIN users u ON u.id = o.salesperson_id
     LEFT JOIN payment_terms t ON t.id = o.payment_term_id WHERE o.number = $1`, [number])).rows[0];
  if (!o) throw new HttpError(404, `Commande inconnue : ${number}`);
  const lines = (await db.query(
    `SELECT l.seq, p.sku, p.name, fr.id AS free_rule_id, fr.name AS free_rule, l.qty, l.qty_shipped, l.qty_cancelled, l.unit_price, l.discount_percent, l.is_free, l.vat_rate,
            COALESCE((SELECT SUM(qty) FROM stock_reservations r WHERE r.order_line_id = l.id), 0) AS qty_reserved,
            COALESCE((SELECT SUM(qty) FROM stock_reservations r WHERE r.order_line_id = l.id AND r.shipment_line_id IS NOT NULL), 0) AS qty_preparing,
            COALESCE((SELECT SUM(available) FROM stock_available a WHERE a.product_id = l.product_id AND a.location_id = $2), 0) AS available,
            COALESCE((SELECT SUM(il.qty) FROM invoice_lines il JOIN shipment_lines sl ON sl.id = il.shipment_line_id WHERE sl.order_line_id = l.id), 0) AS qty_invoiced
     FROM sales_order_lines l JOIN products p ON p.id = l.product_id LEFT JOIN free_goods_rules fr ON fr.id = l.free_rule_id
     WHERE l.order_id = $1 ORDER BY l.seq`,
    [o.id, o.location_id])).rows
    .map((l) => {
      const qty = Number(l.qty);
      const open = qty - Number(l.qty_shipped) - Number(l.qty_cancelled);
      return { ...l, amount_net: lineAmount(qty, Number(l.unit_price), Number(l.discount_percent)),
        qty_backorder: Math.max(0, open - Number(l.qty_reserved)) };
    });
  const shipments = (await db.query(
    `SELECT s.number, s.status, s.shipped_on, s.created_at, s.carrier, s.tracking,
            json_agg(json_build_object('sku', p.sku, 'name', p.name, 'lot', lo.code, 'qty_requested', sl.qty_requested,
                                       'qty', COALESCE(sl.qty_shipped, sl.qty_requested), 'qty_shipped', sl.qty_shipped, 'gap_reason', sl.gap_reason,
                                       'gap_action', sl.gap_action, 'gap_resolution', sl.gap_resolution, 'gap_note', sl.gap_note)
                     ORDER BY ol.seq, lo.expires_on NULLS LAST, lo.code) AS lines
     FROM shipments s JOIN shipment_lines sl ON sl.shipment_id = s.id JOIN sales_order_lines ol ON ol.id = sl.order_line_id
     JOIN products p ON p.id = ol.product_id LEFT JOIN lots lo ON lo.id = sl.lot_id
     WHERE s.order_id = $1 GROUP BY s.id ORDER BY s.created_at`, [o.id])).rows;
  const invoices = (await db.query(
    `SELECT i.number, i.kind, i.issued_on, i.due_on, i.total_net, i.total_gross, b.balance FROM invoices i JOIN invoice_balances b ON b.invoice_id = i.id
     WHERE i.order_id = $1 ORDER BY i.issued_on, i.number`, [o.id])).rows;
  const deposits = (await db.query(
    `SELECT p.received_on, p.amount, p.method, p.bank_ref, b.unallocated FROM payments p JOIN payment_balances b ON b.payment_id = p.id
     WHERE p.order_id = $1 ORDER BY p.received_on`, [o.id])).rows;
  const { id: _id, location_id: _loc, ...head } = o;
  const totalNet = round2(lines.reduce((s, l) => s + l.amount_net, 0));
  // TVA calculée par taux sur la base cumulée, exactement comme sur la facture (sinon les centimes divergent).
  const totalTax = vatByRate(lines.map((l) => ({ rate: Number(l.vat_rate), amount: l.amount_net }))).tax;
  const toInvoice = (await db.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id
     WHERE s.order_id = $1 AND s.status = 'shipped' AND sl.qty_shipped > 0
       AND NOT EXISTS (SELECT 1 FROM invoice_lines il WHERE il.shipment_line_id = sl.id)`, [o.id])).rows[0]!.n;
  const totalGross = round2(totalNet + totalTax);
  return { ...head, total_net: totalNet, total_tax: totalTax, total_gross: totalGross,
    to_invoice: Number(toInvoice) > 0, lines, shipments, invoices, deposits,
    deposit: await depositStatus(db, o.id), free_goods: await freeGoodsInfo(db, o.id) };
}

export async function invoiceDetail(db: pg.PoolClient, number: string) {
  const i = (await db.query(
    `SELECT i.id, i.number, i.kind, i.issued_on, i.due_on, i.total_net, i.total_tax, i.total_gross, i.currency, b.credited, b.paid, b.balance,
            p.code AS customer, p.name AS customer_name, p.country AS customer_country, p.vat_number AS customer_vat,
            p.billing_address AS customer_address, o.number AS order_number, o.external_ref AS order_ref, o.ordered_on AS order_date,
            o.shipping_address, t.label AS payment_term_label
     FROM invoices i JOIN invoice_balances b ON b.invoice_id = i.id JOIN parties p ON p.id = i.party_id
     LEFT JOIN sales_orders o ON o.id = i.order_id LEFT JOIN payment_terms t ON t.id = o.payment_term_id WHERE i.number = $1`, [number])).rows[0];
  if (!i) throw new HttpError(404, `Facture inconnue : ${number}`);
  const lines = (await db.query(
    `SELECT p.sku, COALESCE(il.description, p.name) AS name, lo.code AS lot, il.qty, il.unit_price, il.discount_percent, il.vat_rate, il.amount_net,
            s.number AS shipment
     FROM invoice_lines il LEFT JOIN products p ON p.id = il.product_id LEFT JOIN shipment_lines sl ON sl.id = il.shipment_line_id
     LEFT JOIN shipments s ON s.id = sl.shipment_id LEFT JOIN sales_order_lines ol ON ol.id = sl.order_line_id
     LEFT JOIN lots lo ON lo.id = sl.lot_id WHERE il.invoice_id = $1 ORDER BY ol.seq NULLS LAST, p.sku, lo.code`, [i.id])).rows;
  const creditNotes = (await db.query('SELECT number, issued_on, reason, total_net, total_gross FROM credit_notes WHERE invoice_id = $1 ORDER BY number', [i.id])).rows;
  const payments = (await db.query(
    `SELECT pm.received_on, a.amount, pm.method, pm.bank_ref, (pm.order_id IS NOT NULL) AS deposit FROM payment_allocations a JOIN payments pm ON pm.id = a.payment_id
     WHERE a.invoice_id = $1 ORDER BY pm.received_on`, [i.id])).rows;
  const installments = (await db.query('SELECT seq, due_on, amount FROM invoice_installments WHERE invoice_id = $1 ORDER BY seq', [i.id])).rows;
  const vat = (await db.query(
    `SELECT vat_rate, SUM(amount_net) AS base FROM invoice_lines WHERE invoice_id = $1 GROUP BY vat_rate ORDER BY vat_rate DESC`, [i.id])).rows
    .map((r) => ({ rate: Number(r.vat_rate), base: round2(Number(r.base)), tax: round2(Number(r.base) * Number(r.vat_rate) / 100) }));
  const shipments = [...new Set(lines.map((l) => l.shipment).filter(Boolean))];
  const { id: _id, ...head } = i;
  const status = Number(i.balance) <= 0 ? 'paid' : i.due_on && new Date(i.due_on) < new Date(new Date().toDateString()) ? 'overdue' : 'open';
  return { ...head, status, lines, vat, shipments, installments, credit_notes: creditNotes, payments };
}

export function registerSales(app: FastifyInstance, { ctx, need }: Guards) {
  // Clients pour la saisie de commande.
  app.get('/customers', { preHandler: need('view', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => (await db.query(
      `SELECT p.code, p.name, p.country, c.code AS channel, p.blocked, t.code AS payment_term, p.shipping_address, p.billing_address, p.vat_number
       FROM parties p LEFT JOIN channels c ON c.id = p.channel_id LEFT JOIN payment_terms t ON t.id = p.payment_term_id
       WHERE p.roles && '{customer,distributor}'::party_role[] ORDER BY p.name`)).rows));

  // Disponible par article dans un entrepôt, avec le prix du canal : ce que la saisie affiche ligne à ligne.
  app.get('/sales/catalogue', { preHandler: need('view', 'sales') }, async (req) => {
    const q = z.object({ channel: z.string().optional(), location: z.string().optional() }).parse(req.query);
    return withContext(ctx(req), async (db) => {
      const ch = await channelFor(db, q.channel, null);
      const loc = await warehouse(db, q.location).catch(() => null);
      return (await db.query(
        `SELECT p.sku, p.name, p.kind::text AS kind, p.range_name,
                (SELECT unit_price FROM channel_prices cp WHERE cp.product_id = p.id AND cp.channel_id = $1 AND cp.valid_from <= CURRENT_DATE
                  ORDER BY valid_from DESC LIMIT 1) AS unit_price,
                COALESCE((SELECT SUM(available) FROM stock_available a WHERE a.product_id = p.id AND a.location_id = $2), 0) AS available
         FROM products p WHERE p.active AND p.kind IN ('finished', 'kit', 'bulk') ORDER BY p.sku`, [ch, loc])).rows;
    });
  });

  app.get('/orders', { preHandler: need('view', 'sales') }, async (req) => {
    const q = z.object({ status: z.string().optional(), customer: z.string().optional() }).parse(req.query);
    return withContext(ctx(req), async (db) => (await db.query(
      `SELECT o.number, o.status::text AS status, o.ordered_on, o.external_ref, p.code AS customer, p.name AS customer_name, c.code AS channel,
              COALESCE(SUM(ROUND(l.qty * l.unit_price * (1 - l.discount_percent / 100), 2)), 0) AS total_net,
              COALESCE(SUM(l.qty), 0) AS qty, COALESCE(SUM(l.qty_shipped), 0) AS qty_shipped
       FROM sales_orders o JOIN parties p ON p.id = o.party_id LEFT JOIN channels c ON c.id = o.channel_id
       LEFT JOIN sales_order_lines l ON l.order_id = o.id
       WHERE ($1::text IS NULL OR o.status::text = ANY(string_to_array($1, ','))) AND ($2::text IS NULL OR p.code = $2)
       GROUP BY o.id, p.code, p.name, c.code ORDER BY o.created_at DESC LIMIT 500`, [q.status ?? null, q.customer ?? null])).rows);
  });

  app.get('/orders/:number', { preHandler: need('view', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => orderDetail(db, (req.params as { number: string }).number)));

  // Création d'un devis (commande en brouillon). Le commercial du compte est celui du binôme, sinon l'auteur.
  app.post('/orders', { preHandler: need('edit', 'sales') }, async (req, reply) => {
    const b = orderInput.parse(req.body);
    const canSetPrice = allows(req.access!.permissions, 'sale_prices', 'edit');
    const detail = await withContext(ctx(req), async (db) => {
      const c = await customer(db, b.customer);
      const ch = await channelFor(db, b.channel, c.channel_id);
      const loc = await warehouse(db, b.location);
      const seller = (await db.query<{ user_id: string }>(
        `SELECT user_id FROM party_assignments WHERE party_id = $1 AND role = 'commercial' LIMIT 1`, [c.id])).rows[0]?.user_id;
      const o = (await db.query<{ id: string; number: string }>(
        `INSERT INTO sales_orders (brand_id, number, party_id, channel_id, location_id, external_ref, requested_on, notes, salesperson_id, created_by,
                                   payment_term_id, shipping_address)
         VALUES (app_brand(), next_number('sales_order', 'CD'), $1, $2, $3, $4, $5, $6, COALESCE($7, app_user()), app_user(), $8, $9) RETURNING id, number`,
        [c.id, ch, loc, b.externalRef ?? null, b.requestedOn ?? null, b.notes ?? null, seller ?? null,
         await termFor(db, b.paymentTerm, c.payment_term_id), b.shippingAddress ?? c.shipping_address ?? c.billing_address])).rows[0]!;
      await writeLines(db, o.id, ch, vatFor(c.country), b.lines, canSetPrice);
      await audit(db, 'sales_order', o.id, 'create', undefined, undefined, 'draft');
      return orderDetail(db, o.number);
    });
    return reply.code(201).send(detail);
  });

  // Modifier un devis : tant qu'il n'est pas confirmé, on réécrit ses lignes.
  app.put('/orders/:number', { preHandler: need('edit', 'sales') }, async (req) => {
    const b = orderInput.parse(req.body);
    const canSetPrice = allows(req.access!.permissions, 'sale_prices', 'edit');
    return withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (o.status !== 'draft') throw new HttpError(409, 'Commande déjà confirmée : elle ne se modifie plus');
      const c = await customer(db, b.customer);
      const ch = await channelFor(db, b.channel, c.channel_id);
      await db.query(`UPDATE sales_orders SET party_id = $2, channel_id = $3, location_id = $4, external_ref = $5, requested_on = $6, notes = $7,
                        payment_term_id = $8, shipping_address = $9 WHERE id = $1`,
        [o.id, c.id, ch, await warehouse(db, b.location), b.externalRef ?? null, b.requestedOn ?? null, b.notes ?? null,
         await termFor(db, b.paymentTerm, c.payment_term_id), b.shippingAddress ?? c.shipping_address ?? c.billing_address]);
      await writeLines(db, o.id, ch, vatFor(c.country), b.lines, canSetPrice);
      await audit(db, 'sales_order', o.id, 'update');
      return orderDetail(db, o.number);
    });
  });

  // Retirer (ou remettre) une offre sur un devis : le commercial garde la main, le journal garde la trace.
  app.post('/orders/:number/free-goods', { preHandler: need('edit', 'sales') }, async (req) => {
    const b = z.object({ rule: z.string().uuid(), off: z.boolean() }).parse(req.body);
    return withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (o.status !== 'draft') throw new HttpError(409, 'Commande déjà confirmée : ses gratuités ne changent plus');
      await db.query(
        `UPDATE sales_orders SET free_rules_off = CASE WHEN $2 THEN array(SELECT DISTINCT unnest(free_rules_off || $3::uuid))
                                                       ELSE array_remove(free_rules_off, $3::uuid) END WHERE id = $1`, [o.id, b.off, b.rule]);
      await applyFreeGoods(db, o.id);
      await audit(db, 'sales_order', o.id, b.off ? 'free_goods_off' : 'free_goods_on', { rule: b.rule });
      return orderDetail(db, o.number);
    });
  });

  // Arrondir la tranche entamée d'une offre sur un devis (5 achetés sur 6 → 1 offert), si l'offre l'autorise.
  app.post('/orders/:number/free-goods/round-up', { preHandler: need('edit', 'sales') }, async (req) => {
    const b = z.object({ rule: z.string().uuid(), on: z.boolean() }).parse(req.body);
    return withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (o.status !== 'draft') throw new HttpError(409, 'Commande déjà confirmée : ses gratuités ne changent plus');
      const r = (await db.query<{ allow_round_up: boolean; name: string }>('SELECT allow_round_up, name FROM free_goods_rules WHERE id = $1', [b.rule])).rows[0];
      if (!r) throw new HttpError(404, 'Offre inconnue');
      if (b.on && !r.allow_round_up) throw new HttpError(403, `L'offre « ${r.name} » ne permet pas d'arrondir la tranche entamée`);
      await db.query(
        `UPDATE sales_orders SET free_rules_round_up = CASE WHEN $2 THEN array(SELECT DISTINCT unnest(free_rules_round_up || $3::uuid))
                                                            ELSE array_remove(free_rules_round_up, $3::uuid) END WHERE id = $1`, [o.id, b.on, b.rule]);
      await applyFreeGoods(db, o.id);
      await audit(db, 'sales_order', o.id, b.on ? 'free_goods_round_up' : 'free_goods_round_down', { rule: b.rule });
      return orderDetail(db, o.number);
    });
  });

  // Confirmer : le devis devient une commande et le stock est réservé. Ce qui manque reste en reliquat.
  app.post('/orders/:number/confirm', { preHandler: need('edit', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (o.status !== 'draft') throw new HttpError(409, 'Commande déjà confirmée');
      await db.query(`UPDATE sales_orders SET status = 'confirmed', confirmed_at = now() WHERE id = $1`, [o.id]);
      await reserve(db, o.id, o.location_id);
      await audit(db, 'sales_order', o.id, 'confirm', undefined, 'draft', 'confirmed');
      return orderDetail(db, o.number);
    }));

  // Annuler : un devis ou une commande non expédiée est annulé ; sinon on solde le reliquat.
  app.post('/orders/:number/cancel', { preHandler: need('edit', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (['closed', 'cancelled'].includes(o.status)) throw new HttpError(409, 'Commande déjà soldée');
      const preparing = (await db.query<{ number: string }>(`SELECT number FROM shipments WHERE order_id = $1 AND status = 'to_prepare'`, [o.id])).rows[0];
      if (preparing) throw new HttpError(409, `Le bon ${preparing.number} est en préparation au dépôt : confirmez-le ou annulez-le d'abord`);
      await db.query('DELETE FROM stock_reservations WHERE order_line_id IN (SELECT id FROM sales_order_lines WHERE order_id = $1)', [o.id]);
      await db.query('UPDATE sales_order_lines SET qty_cancelled = qty - qty_shipped WHERE order_id = $1', [o.id]);
      const shipped = Number((await db.query<{ n: string }>('SELECT COALESCE(SUM(qty_shipped), 0) AS n FROM sales_order_lines WHERE order_id = $1', [o.id])).rows[0]!.n);
      const status = shipped > 0 ? 'closed' : 'cancelled';
      await db.query('UPDATE sales_orders SET status = $2 WHERE id = $1', [o.id, status]);
      await audit(db, 'sales_order', o.id, 'cancel', undefined, o.status, status);
      return orderDetail(db, o.number);
    }));

  app.get('/invoices', { preHandler: need('view', 'invoicing') }, async (req) => {
    const q = z.object({ open: z.enum(['true', 'false']).optional(), customer: z.string().optional() }).parse(req.query);
    return withContext(ctx(req), async (db) => (await db.query(
      `SELECT i.number, i.kind, i.issued_on, i.due_on, i.total_net, i.total_gross, b.balance, p.code AS customer, p.name AS customer_name, o.number AS order_number,
              CASE WHEN b.balance <= 0 THEN 'paid' WHEN i.due_on < CURRENT_DATE THEN 'overdue' ELSE 'open' END AS status
       FROM invoices i JOIN invoice_balances b ON b.invoice_id = i.id JOIN parties p ON p.id = i.party_id LEFT JOIN sales_orders o ON o.id = i.order_id
       WHERE ($1::boolean IS NOT TRUE OR b.balance > 0) AND ($2::text IS NULL OR p.code = $2)
       ORDER BY i.issued_on DESC, i.number DESC LIMIT 500`, [q.open === 'true', q.customer ?? null])).rows);
  });

  app.get('/invoices/:number', { preHandler: need('view', 'invoicing') }, async (req) =>
    withContext(ctx(req), async (db) => invoiceDetail(db, (req.params as { number: string }).number)));

  // Encaissement affecté à une facture (virement, prélèvement, chèque, carte).
  app.post('/invoices/:number/payments', { preHandler: need('edit', 'invoicing') }, async (req, reply) => {
    const b = z.object({ amount: num.refine((x) => x > 0), receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      method: z.string().optional(), bankRef: z.string().optional() }).parse(req.body);
    return idempotent(req, reply, ctx(req), 201, async (db) => {
      const i = (await db.query<{ id: string; party_id: string; balance: string }>(
        `SELECT i.id, i.party_id, b.balance FROM invoices i JOIN invoice_balances b ON b.invoice_id = i.id WHERE i.number = $1 FOR UPDATE OF i`,
        [(req.params as { number: string }).number])).rows[0];
      if (!i) throw new HttpError(404, 'Facture inconnue');
      if (round2(b.amount) > round2(Number(i.balance))) throw new HttpError(400, `Le montant dépasse le reste à payer (${Number(i.balance).toFixed(2)} €)`);
      const p = (await db.query<{ id: string }>(
        `INSERT INTO payments (brand_id, party_id, received_on, amount, method, bank_ref, created_by)
         VALUES (app_brand(), $1, COALESCE($2::date, CURRENT_DATE), $3, $4, $5, app_user()) RETURNING id`,
        [i.party_id, b.receivedOn ?? null, round2(b.amount), b.method ?? null, b.bankRef ?? null])).rows[0]!;
      await db.query('INSERT INTO payment_allocations (payment_id, brand_id, invoice_id, amount) VALUES ($1, app_brand(), $2, $3)', [p.id, i.id, round2(b.amount)]);
      await audit(db, 'invoice', i.id, 'payment', { amount: round2(b.amount), method: b.method });
      return invoiceDetail(db, (req.params as { number: string }).number);
    });
  });

  // Avoir sur une facture : total, ou par article. Option : remettre la marchandise en stock (retour).
  app.post('/invoices/:number/credit-notes', { preHandler: need('edit', 'invoicing') }, async (req, reply) => {
    const b = z.object({ reason: z.string().min(3, 'motif obligatoire'),
      lines: z.array(z.object({ sku: z.string(), qty: num.refine((x) => x > 0) })).optional(),
      restock: z.boolean().optional(), restockLocation: z.string().optional() }).parse(req.body);
    return idempotent(req, reply, ctx(req), 201, async (db) => {
      const number = (req.params as { number: string }).number;
      const inv = (await db.query<{ id: string }>('SELECT id FROM invoices WHERE number = $1 FOR UPDATE', [number])).rows[0];
      if (!inv) throw new HttpError(404, 'Facture inconnue');
      const avail = (await db.query<{ id: string; sku: string; product_id: string; lot_id: string | null; unit_price: string; discount_percent: string; vat_rate: string; left: string }>(
        `SELECT il.id, p.sku, il.product_id, sl.lot_id, il.unit_price, il.discount_percent, il.vat_rate,
                il.qty - COALESCE((SELECT SUM(cl.qty) FROM credit_note_lines cl WHERE cl.invoice_line_id = il.id), 0) AS left
         FROM invoice_lines il JOIN products p ON p.id = il.product_id LEFT JOIN shipment_lines sl ON sl.id = il.shipment_line_id
         WHERE il.invoice_id = $1 ORDER BY p.sku`, [inv.id])).rows.filter((l) => Number(l.left) > 0);
      const picks: { line: (typeof avail)[number]; qty: number }[] = [];
      if (!b.lines) for (const l of avail) picks.push({ line: l, qty: Number(l.left) });
      else for (const want of b.lines) {
        let q = want.qty;
        for (const l of avail.filter((x) => x.sku === want.sku)) {
          const already = picks.filter((p) => p.line.id === l.id).reduce((s, p) => s + p.qty, 0);
          const take = Math.min(q, Number(l.left) - already);
          if (take > 0) { picks.push({ line: l, qty: take }); q -= take; }
        }
        if (q > 0) throw new HttpError(400, `${want.sku} : on ne peut pas créditer plus que la quantité facturée restante`);
      }
      if (!picks.length) throw new HttpError(409, 'Cette facture est déjà entièrement créditée');
      const restock = b.restock || b.restockLocation ? await warehouse(db, b.restockLocation || undefined) : null;
      // Montants calculés avant d'écrire : l'avoir est inséré une fois, complet (la base refuse ensuite toute modification).
      const rows = picks.map(({ line, qty }) => ({ line, qty, amount: lineAmount(qty, Number(line.unit_price), Number(line.discount_percent)) }));
      const t = vatByRate(rows.map((r) => ({ rate: Number(r.line.vat_rate), amount: r.amount })));
      const cn = (await db.query<{ id: string; number: string }>(
        `INSERT INTO credit_notes (brand_id, number, invoice_id, reason, total_net, total_tax, total_gross, created_by)
         VALUES (app_brand(), next_number('credit_note', 'AV'), $1, $2, $3, $4, $5, app_user()) RETURNING id, number`,
        [inv.id, b.reason, t.net, t.tax, t.gross])).rows[0]!;
      for (const { line, qty, amount } of rows) {
        await db.query(`INSERT INTO credit_note_lines (brand_id, credit_note_id, invoice_line_id, product_id, qty, unit_price, discount_percent, vat_rate, amount_net)
                        VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8)`,
          [cn.id, line.id, line.product_id, qty, line.unit_price, line.discount_percent, line.vat_rate, amount]);
        if (restock) {
          await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, source_type, source_id, created_by)
                          VALUES (app_brand(), $1, $2, $3, $4, 'return', $5, 'credit_note', $6, app_user())`,
            [line.product_id, restock, line.lot_id, qty, b.reason, cn.id]);
        }
      }
      await audit(db, 'credit_note', cn.id, 'issue', { invoice: number, total_net: t.net, reason: b.reason, restock: !!restock });
      return { credit_note: cn.number, invoice: await invoiceDetail(db, number) };
    });
  });
}
