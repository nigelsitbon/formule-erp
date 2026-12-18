import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { audit, num, round2 } from './sales.js';

// Achats : commande fournisseur (brouillon) → envoyée → réceptions partielles par lot → reçue ou soldée.
// Livraison à l'entrepôt ou directement chez un façonnier. Le prix vient du tarif fournisseur (paliers compris),
// modifiable ligne à ligne. Chaque réception entre en stock et recalcule le coût moyen pondéré de l'article.

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const round5 = (n: number) => Math.round(n * 100000) / 100000;

const poInput = z.object({
  vendor: z.string().min(1),
  location: z.string().optional(),
  expectedOn: day.optional(),
  vendorRef: z.string().optional(),
  notes: z.string().optional(),
  lines: z.array(z.object({ sku: z.string().min(1), qty: num.refine((x) => x > 0, 'quantité positive'),
    unitPrice: num.refine((x) => x >= 0).optional() })).min(1, 'au moins une ligne'),
});

async function vendorOf(db: pg.PoolClient, code: string) {
  const v = (await db.query<{ id: string; name: string; roles: string[]; blocked: boolean }>(
    'SELECT id, name, roles::text[] AS roles, blocked FROM parties WHERE code = $1', [code])).rows[0];
  if (!v) throw new HttpError(404, `Fournisseur inconnu : ${code}`);
  if (!v.roles.some((r) => r === 'vendor' || r === 'subcontractor')) throw new HttpError(400, `${code} n'est pas fournisseur`);
  if (v.blocked) throw new HttpError(409, `${v.name} est bloqué : aucune nouvelle commande`);
  return v;
}

async function locationOf(db: pg.PoolClient, code?: string) {
  const r = code
    ? (await db.query<{ id: string }>('SELECT id FROM locations WHERE code = $1', [code])).rows[0]
    : (await db.query<{ id: string }>(`SELECT id FROM locations WHERE kind = 'warehouse' ORDER BY code LIMIT 1`)).rows[0];
  if (!r) throw new HttpError(400, code ? `Emplacement inconnu : ${code}` : 'Aucun entrepôt : créez-en un');
  return r.id;
}

async function writeLines(db: pg.PoolClient, orderId: string, vendorId: string, lines: z.infer<typeof poInput>['lines']) {
  await db.query('DELETE FROM purchase_order_lines WHERE order_id = $1', [orderId]);
  let seq = 0;
  for (const l of lines) {
    const p = (await db.query<{ id: string }>(
      'SELECT id FROM products WHERE sku = $1 OR lower(legacy_ref) = lower($1) ORDER BY (sku = $1) DESC LIMIT 1', [l.sku])).rows[0];
    if (!p) throw new HttpError(404, `Article inconnu : ${l.sku}`);
    const ps = (await db.query<{ id: string; vendor_ref: string | null; price: string }>(
      `SELECT id, vendor_ref, supplier_price(id, $3) AS price FROM product_suppliers
       WHERE product_id = $1 AND vendor_id = $2 ORDER BY is_default DESC LIMIT 1`, [p.id, vendorId, l.qty])).rows[0];
    const price = l.unitPrice ?? (ps ? Number(ps.price) : undefined);
    if (price === undefined) throw new HttpError(400, `${l.sku} n'a pas de tarif chez ce fournisseur : indiquez le prix`);
    await db.query(
      `INSERT INTO purchase_order_lines (brand_id, order_id, seq, product_id, product_supplier_id, vendor_ref, qty, unit_price)
       VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7)`,
      [orderId, ++seq, p.id, ps?.id ?? null, ps?.vendor_ref ?? null, l.qty, round5(price)]);
  }
}

async function lockPo(db: pg.PoolClient, number: string) {
  const o = (await db.query<{ id: string; number: string; status: string; vendor_id: string; location_id: string }>(
    'SELECT id, number, status, vendor_id, location_id FROM purchase_orders WHERE number = $1 FOR UPDATE', [number])).rows[0];
  if (!o) throw new HttpError(404, `Commande fournisseur inconnue : ${number}`);
  return o;
}

async function poDetail(db: pg.PoolClient, number: string) {
  const o = (await db.query(
    `SELECT o.id, o.number, o.status, o.ordered_on, o.expected_on, o.vendor_ref, o.notes, o.currency, o.sent_at, o.closed_reason,
            v.code AS vendor, v.name AS vendor_name, v.email AS vendor_email, v.billing_address AS vendor_address,
            l.code AS location, l.name AS location_name, l.kind::text AS location_kind, u.name AS created_by
     FROM purchase_orders o JOIN parties v ON v.id = o.vendor_id JOIN locations l ON l.id = o.location_id
     LEFT JOIN users u ON u.id = o.created_by WHERE o.number = $1`, [number])).rows[0];
  if (!o) throw new HttpError(404, `Commande fournisseur inconnue : ${number}`);
  const lines = (await db.query(
    `SELECT l.seq, p.sku, p.name, p.unit, p.lot_tracked, l.vendor_ref, l.qty, l.unit_price, l.qty_received, l.qty_cancelled,
            GREATEST(l.qty - l.qty_received - l.qty_cancelled, 0) AS qty_open, ps.moq
     FROM purchase_order_lines l JOIN products p ON p.id = l.product_id LEFT JOIN product_suppliers ps ON ps.id = l.product_supplier_id
     WHERE l.order_id = $1 ORDER BY l.seq`, [o.id])).rows
    .map((l) => ({ ...l, amount: round2(Number(l.qty) * Number(l.unit_price)) }));
  const receipts = (await db.query(
    `SELECT r.number, r.received_on, r.delivery_note, loc.code AS location, u.name AS received_by,
            json_agg(json_build_object('sku', p.sku, 'lot', lo.code, 'expires_on', lo.expires_on, 'qty', rl.qty,
                                       'qty_refused', rl.qty_refused, 'refused_reason', rl.refused_reason) ORDER BY ol.seq) AS lines
     FROM purchase_receipts r JOIN purchase_receipt_lines rl ON rl.receipt_id = r.id
     JOIN purchase_order_lines ol ON ol.id = rl.order_line_id JOIN products p ON p.id = ol.product_id
     LEFT JOIN lots lo ON lo.id = rl.lot_id JOIN locations loc ON loc.id = r.location_id LEFT JOIN users u ON u.id = r.created_by
     WHERE r.order_id = $1 GROUP BY r.id, loc.code, u.name ORDER BY r.created_at`, [o.id])).rows;
  const { id: _id, ...head } = o;
  return { ...head, total: round2(lines.reduce((s, l) => s + l.amount, 0)), lines, receipts };
}

// Coût moyen pondéré : (stock avant × CMP avant + quantité reçue × prix) / (stock avant + quantité reçue).
// Stock négatif ou CMP inconnu : le prix de la réception devient le CMP.
async function updateAvgCost(db: pg.PoolClient, productId: string, qty: number, unitCost: number, sourceId: string) {
  const r = (await db.query<{ stock: string; avg_cost: string | null }>(
    `SELECT COALESCE((SELECT SUM(qty) FROM stock_levels WHERE product_id = $1), 0) AS stock, avg_cost FROM products WHERE id = $1 FOR UPDATE`,
    [productId])).rows[0]!;
  const before = Number(r.stock);
  const cost = r.avg_cost === null ? null : Number(r.avg_cost);
  const after = cost === null || before <= 0 ? unitCost : round5((before * cost + qty * unitCost) / (before + qty));
  await db.query('UPDATE products SET avg_cost = $2 WHERE id = $1', [productId, after]);
  await db.query(
    `INSERT INTO product_cost_history (brand_id, product_id, stock_before, cost_before, qty_in, unit_cost_in, cost_after, source_type, source_id)
     VALUES (app_brand(), $1, $2, $3, $4, $5, $6, 'purchase_receipt', $7)`, [productId, before, cost, qty, unitCost, after, sourceId]);
}

const receiptInput = z.object({
  location: z.string().optional(),
  receivedOn: day.optional(),
  deliveryNote: z.string().optional(),
  notes: z.string().optional(),
  // Accepter plus que le reste à recevoir (sur-livraison du fournisseur), de façon explicite et tracée.
  acceptOver: z.boolean().optional(),
  lines: z.array(z.object({
    sku: z.string().min(1),
    qty: num.refine((x) => x >= 0),
    lot: z.string().trim().optional(),
    expiresOn: day.optional(),
    refused: num.refine((x) => x >= 0).optional(),
    refusedReason: z.string().trim().optional(),
  })).min(1, 'au moins une ligne'),
});

export function registerPurchasing(app: FastifyInstance, { ctx, need }: Guards) {
  // Fournisseurs (et façonniers qui vendent) pour la saisie.
  app.get('/vendors', { preHandler: need('view', 'purchasing') }, async (req) =>
    withContext(ctx(req), async (db) => (await db.query(
      `SELECT code, name, country, email, blocked FROM parties WHERE roles && '{vendor,subcontractor}'::party_role[] ORDER BY name`)).rows));

  // Ce que vend un fournisseur : référence, prix de base, paliers, minimum de commande, et le stock actuel.
  app.get('/purchasing/catalogue', { preHandler: need('view', 'purchasing') }, async (req) => {
    const q = z.object({ vendor: z.string().optional() }).parse(req.query);
    return withContext(ctx(req), async (db) => (await db.query(
      `SELECT p.sku, p.name, p.kind::text AS kind, p.unit, p.lot_tracked, ps.vendor_ref, ps.unit_price, ps.moq, ps.packaging,
              (SELECT json_agg(json_build_object('min_qty', b.min_qty, 'unit_price', b.unit_price) ORDER BY b.min_qty)
                 FROM supplier_price_breaks b WHERE b.product_supplier_id = ps.id) AS breaks,
              COALESCE((SELECT SUM(qty) FROM stock_levels s WHERE s.product_id = p.id), 0) AS on_hand,
              COALESCE((SELECT SUM(l.qty - l.qty_received - l.qty_cancelled) FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.order_id
                        WHERE l.product_id = p.id AND o.status IN ('draft', 'sent', 'partial')), 0) AS on_order
       FROM products p LEFT JOIN parties v ON v.code = $1
       LEFT JOIN LATERAL (SELECT * FROM product_suppliers x WHERE x.product_id = p.id AND x.vendor_id = v.id ORDER BY x.is_default DESC LIMIT 1) ps ON true
       WHERE p.active AND ($1::text IS NULL OR ps.id IS NOT NULL)
       ORDER BY p.sku LIMIT 2000`, [q.vendor ?? null])).rows);
  });

  app.get('/purchase-orders', { preHandler: need('view', 'purchasing') }, async (req) => {
    const q = z.object({ status: z.string().optional(), vendor: z.string().optional() }).parse(req.query);
    return withContext(ctx(req), async (db) => (await db.query(
      `SELECT o.number, o.status, o.ordered_on, o.expected_on, v.code AS vendor, v.name AS vendor_name, l.code AS location,
              COALESCE(SUM(ROUND(pl.qty * pl.unit_price, 2)), 0) AS total,
              COALESCE(SUM(pl.qty), 0) AS qty, COALESCE(SUM(pl.qty_received), 0) AS qty_received,
              (o.status IN ('sent', 'partial') AND o.expected_on < CURRENT_DATE) AS late
       FROM purchase_orders o JOIN parties v ON v.id = o.vendor_id JOIN locations l ON l.id = o.location_id
       LEFT JOIN purchase_order_lines pl ON pl.order_id = o.id
       WHERE ($1::text IS NULL OR o.status = ANY(string_to_array($1, ','))) AND ($2::text IS NULL OR v.code = $2)
       GROUP BY o.id, v.code, v.name, l.code ORDER BY o.created_at DESC LIMIT 500`, [q.status ?? null, q.vendor ?? null])).rows);
  });

  app.get('/purchase-orders/:number', { preHandler: need('view', 'purchasing') }, async (req) =>
    withContext(ctx(req), async (db) => poDetail(db, (req.params as { number: string }).number)));

  app.post('/purchase-orders', { preHandler: need('edit', 'purchasing') }, async (req, reply) => {
    const b = poInput.parse(req.body);
    const detail = await withContext(ctx(req), async (db) => {
      const v = await vendorOf(db, b.vendor);
      const o = (await db.query<{ id: string; number: string }>(
        `INSERT INTO purchase_orders (brand_id, number, vendor_id, location_id, expected_on, vendor_ref, notes, created_by)
         VALUES (app_brand(), next_number('purchase_order', 'CF'), $1, $2, $3, $4, $5, app_user()) RETURNING id, number`,
        [v.id, await locationOf(db, b.location), b.expectedOn ?? null, b.vendorRef ?? null, b.notes ?? null])).rows[0]!;
      await writeLines(db, o.id, v.id, b.lines);
      await audit(db, 'purchase_order', o.id, 'create', undefined, undefined, 'draft');
      return poDetail(db, o.number);
    });
    return reply.code(201).send(detail);
  });

  app.put('/purchase-orders/:number', { preHandler: need('edit', 'purchasing') }, async (req) => {
    const b = poInput.parse(req.body);
    return withContext(ctx(req), async (db) => {
      const o = await lockPo(db, (req.params as { number: string }).number);
      if (o.status !== 'draft') throw new HttpError(409, 'Commande déjà envoyée : elle ne se modifie plus');
      const v = await vendorOf(db, b.vendor);
      await db.query('UPDATE purchase_orders SET vendor_id = $2, location_id = $3, expected_on = $4, vendor_ref = $5, notes = $6 WHERE id = $1',
        [o.id, v.id, await locationOf(db, b.location), b.expectedOn ?? null, b.vendorRef ?? null, b.notes ?? null]);
      await writeLines(db, o.id, v.id, b.lines);
      await audit(db, 'purchase_order', o.id, 'update');
      return poDetail(db, o.number);
    });
  });

  // Envoyée : le bon part chez le fournisseur (imprimé ou PDF). Elle ne se modifie plus ; elle attend ses réceptions.
  app.post('/purchase-orders/:number/send', { preHandler: need('edit', 'purchasing') }, async (req) => {
    const b = z.object({ vendorRef: z.string().optional(), expectedOn: day.optional() }).parse(req.body ?? {});
    return withContext(ctx(req), async (db) => {
      const o = await lockPo(db, (req.params as { number: string }).number);
      if (o.status !== 'draft') throw new HttpError(409, 'Commande déjà envoyée');
      await db.query(`UPDATE purchase_orders SET status = 'sent', sent_at = now(), vendor_ref = COALESCE($2, vendor_ref),
                      expected_on = COALESCE($3::date, expected_on) WHERE id = $1`, [o.id, b.vendorRef ?? null, b.expectedOn ?? null]);
      await audit(db, 'purchase_order', o.id, 'send', undefined, 'draft', 'sent');
      return poDetail(db, o.number);
    });
  });

  // Réception : ce qui est arrivé, par lot. Le refusé (non conforme) reste dû par le fournisseur.
  app.post('/purchase-orders/:number/receipts', { preHandler: need('edit', 'purchasing', 'stock') }, async (req, reply) => {
    const b = receiptInput.parse(req.body);
    const detail = await withContext(ctx(req), async (db) => {
      const o = await lockPo(db, (req.params as { number: string }).number);
      if (!['sent', 'partial'].includes(o.status)) {
        throw new HttpError(409, o.status === 'draft' ? 'Envoyez d’abord la commande au fournisseur' : 'Commande déjà reçue ou soldée');
      }
      const locationId = b.location ? await locationOf(db, b.location) : o.location_id;
      const lines = (await db.query<{ id: string; product_id: string; sku: string; lot_tracked: boolean; unit_price: string; open: string }>(
        `SELECT l.id, l.product_id, p.sku, p.lot_tracked, l.unit_price, l.qty - l.qty_received - l.qty_cancelled AS open
         FROM purchase_order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = $1 ORDER BY l.seq`, [o.id])).rows;
      const r = (await db.query<{ id: string; number: string }>(
        `INSERT INTO purchase_receipts (brand_id, number, order_id, location_id, received_on, delivery_note, notes, created_by)
         VALUES (app_brand(), next_number('purchase_receipt', 'RC'), $1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, app_user()) RETURNING id, number`,
        [o.id, locationId, b.receivedOn ?? null, b.deliveryNote ?? null, b.notes ?? null])).rows[0]!;
      const received = new Map<string, number>();
      const overs: string[] = [];
      for (const want of b.lines) {
        const refused = want.refused ?? 0;
        if (want.qty <= 0 && refused <= 0) continue;
        const line = lines.find((l) => l.sku === want.sku);
        if (!line) throw new HttpError(400, `${want.sku} n'est pas sur cette commande`);
        if (refused > 0 && !want.refusedReason) throw new HttpError(400, `${want.sku} : motif du refus obligatoire`);
        const already = received.get(line.id) ?? 0;
        if (already + want.qty > Number(line.open) + 0.00001) {
          if (!b.acceptOver) throw new HttpError(409, `${want.sku} : ${already + want.qty} reçu pour ${Number(line.open)} attendu. Cochez « accepter la sur-livraison » si c'est voulu`);
          overs.push(want.sku);
        }
        let lotId: string | null = null;
        if (want.qty > 0 && line.lot_tracked && !want.lot) throw new HttpError(400, `${want.sku} : n° de lot obligatoire (article suivi par lot)`);
        if (want.lot) {
          lotId = (await db.query<{ id: string }>(
            `INSERT INTO lots (brand_id, product_id, code, expires_on) VALUES (app_brand(), $1, $2, $3)
             ON CONFLICT (brand_id, product_id, code) DO UPDATE SET expires_on = COALESCE(EXCLUDED.expires_on, lots.expires_on) RETURNING id`,
            [line.product_id, want.lot, want.expiresOn ?? null])).rows[0]!.id;
        }
        const cost = Number(line.unit_price);
        await db.query(
          `INSERT INTO purchase_receipt_lines (brand_id, receipt_id, order_line_id, lot_id, qty, qty_refused, refused_reason, unit_cost)
           VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7)`, [r.id, line.id, lotId, want.qty, refused, want.refusedReason || null, cost]);
        if (want.qty > 0) {
          await updateAvgCost(db, line.product_id, want.qty, cost, r.id);
          await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, source_type, source_id, created_by)
                          VALUES (app_brand(), $1, $2, $3, $4, 'receipt', 'purchase_receipt', $5, app_user())`,
            [line.product_id, locationId, lotId, want.qty, r.id]);
          await db.query('UPDATE purchase_order_lines SET qty_received = qty_received + $2 WHERE id = $1', [line.id, want.qty]);
          received.set(line.id, already + want.qty);
        }
      }
      const count = (await db.query<{ n: string }>('SELECT COUNT(*) AS n FROM purchase_receipt_lines WHERE receipt_id = $1', [r.id])).rows[0]!.n;
      if (!Number(count)) throw new HttpError(400, 'Rien de reçu : saisissez au moins une quantité');
      const open = Number((await db.query<{ n: string }>(
        'SELECT COUNT(*) AS n FROM purchase_order_lines WHERE order_id = $1 AND qty > qty_received + qty_cancelled', [o.id])).rows[0]!.n);
      const status = open ? 'partial' : 'received';
      await db.query('UPDATE purchase_orders SET status = $2 WHERE id = $1', [o.id, status]);
      await audit(db, 'purchase_receipt', r.id, 'receive', { order: o.number, over: overs }, o.status, status);
      return { receipt: r.number, order: await poDetail(db, o.number) };
    });
    return reply.code(201).send(detail);
  });

  // Solder le reliquat (le fournisseur ne livrera pas le reste) ; une commande jamais reçue est annulée.
  app.post('/purchase-orders/:number/close', { preHandler: need('edit', 'purchasing') }, async (req) => {
    const b = z.object({ reason: z.string().trim().min(3, 'motif obligatoire') }).parse(req.body ?? {});
    return withContext(ctx(req), async (db) => {
      const o = await lockPo(db, (req.params as { number: string }).number);
      if (['received', 'closed', 'cancelled'].includes(o.status)) throw new HttpError(409, 'Commande déjà soldée');
      await db.query('UPDATE purchase_order_lines SET qty_cancelled = GREATEST(qty - qty_received, 0) WHERE order_id = $1', [o.id]);
      const got = Number((await db.query<{ n: string }>('SELECT COALESCE(SUM(qty_received), 0) AS n FROM purchase_order_lines WHERE order_id = $1', [o.id])).rows[0]!.n);
      const status = got > 0 ? 'closed' : 'cancelled';
      await db.query('UPDATE purchase_orders SET status = $2, closed_reason = $3 WHERE id = $1', [o.id, status, b.reason]);
      await audit(db, 'purchase_order', o.id, 'close', { reason: b.reason }, o.status, status);
      return poDetail(db, o.number);
    });
  });
}
