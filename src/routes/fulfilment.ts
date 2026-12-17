import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { audit, depositStatus, invoiceDetail, lineAmount, lockOrder, num, orderDetail, reserve, round2 } from './sales.js';

// Après la commande : acompte, expédition en deux temps, facture.
//
// 1. Acompte : si les conditions de paiement demandent un paiement avant enlèvement (export), aucun bon de livraison
//    ne peut être préparé tant qu'il n'est pas reçu. La direction ou la compta peut lever le blocage, avec un motif.
// 2. Bon de livraison « à préparer » : le stock réservé est attaché au BL, envoyé au dépôt.
// 3. Confirmation du dépôt : les quantités réellement parties. Une ligne absente de la confirmation compte zéro,
//    l'écart reste écrit sur le BL et la quantité revient en reliquat sur la commande. Rien n'est ignoré en silence.
// 4. Facture : tout ce qui est parti et pas encore facturé, échéances selon les conditions, acomptes déduits.

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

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

const confirmInput = z.object({
  // Sans lignes : tout ce qui était demandé est parti. Avec lignes : ce que le dépôt a confirmé, le reste compte zéro.
  lines: z.array(z.object({ sku: z.string().min(1), lot: z.string().optional(), qty: num.refine((x) => x >= 0), reason: z.string().optional() })).optional(),
  shippedOn: day.optional(),
  carrier: z.string().optional(),
  tracking: z.string().optional(),
});

async function confirmShipment(db: pg.PoolClient, number: string, b: z.infer<typeof confirmInput>) {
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

  const served = new Map<string, { qty: number; reason?: string }>();
  if (!b.lines) for (const l of lines) served.set(l.id, { qty: Number(l.qty_requested) });
  else {
    for (const want of b.lines) {
      const candidates = lines.filter((l) => l.sku === want.sku && (want.lot === undefined || want.lot === '' || l.lot === want.lot));
      if (!candidates.length) throw new HttpError(400, `${want.sku}${want.lot ? ` lot ${want.lot}` : ''} n'est pas sur ce bon de livraison`);
      let left = want.qty;
      for (const l of candidates) {
        const already = served.get(l.id)?.qty ?? 0;
        const take = Math.min(left, Number(l.qty_requested) - already);
        served.set(l.id, { qty: already + take, reason: want.reason ?? served.get(l.id)?.reason });
        left -= take;
      }
      if (left > 0.00001) throw new HttpError(400, `${want.sku} : plus que la quantité demandée sur le bon (${want.qty} confirmé)`);
    }
  }

  const gaps: { sku: string; lot: string | null; requested: number; shipped: number; reason: string }[] = [];
  for (const l of lines) {
    const got = served.get(l.id);
    const shipped = got?.qty ?? 0;
    const requested = Number(l.qty_requested);
    const reason = shipped < requested ? (got?.reason?.trim() || (got ? 'Quantité partielle confirmée par le dépôt' : 'Absent de la confirmation du dépôt')) : null;
    if (reason) gaps.push({ sku: l.sku, lot: l.lot, requested, shipped, reason });
    await db.query('UPDATE shipment_lines SET qty_shipped = $2, gap_reason = $3 WHERE id = $1', [l.id, shipped, reason]);
    if (shipped > 0) {
      await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, source_type, source_id, created_by)
                      VALUES (app_brand(), $1, $2, $3, $4, 'shipment', 'shipment', $5, app_user())`, [l.product_id, s.location_id, l.lot_id, -shipped, s.id]);
      await db.query('UPDATE sales_order_lines SET qty_shipped = qty_shipped + $2 WHERE id = $1', [l.order_line_id, shipped]);
    }
    // La réservation attachée au BL est soldée : ce qui n'est pas parti redevient du reliquat sur la commande.
    await db.query('DELETE FROM stock_reservations WHERE shipment_line_id = $1', [l.id]);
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
  const lines = (await db.query(
    `SELECT p.sku, p.name, p.ean, lo.code AS lot, lo.expires_on, sl.qty_requested, sl.qty_shipped, sl.gap_reason
     FROM shipment_lines sl JOIN sales_order_lines ol ON ol.id = sl.order_line_id JOIN products p ON p.id = ol.product_id
     LEFT JOIN lots lo ON lo.id = sl.lot_id WHERE sl.shipment_id = $1 ORDER BY ol.seq, lo.expires_on NULLS LAST, lo.code`, [s.id])).rows;
  const { id: _id, ...head } = s;
  return { ...head, lines };
}

export function registerFulfilment(app: FastifyInstance, { ctx, need }: Guards) {
  // Conditions de paiement de la marque, avec leurs échéances.
  app.get('/payment-terms', { preHandler: need('view', 'sales', 'invoicing') }, async (req) =>
    withContext(ctx(req), async (db) => (await db.query(
      `SELECT t.code, t.label, json_agg(json_build_object('percent', i.percent, 'days', i.days, 'basis', i.basis, 'beforeShipment', i.before_shipment)
                                        ORDER BY i.seq) AS installments
       FROM payment_terms t JOIN payment_term_installments i ON i.term_id = t.id GROUP BY t.id ORDER BY t.code`)).rows));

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
    const detail = await withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      if (['closed', 'cancelled'].includes(o.status)) throw new HttpError(409, 'Commande soldée : enregistrez le paiement sur sa facture');
      const d = await orderDetail(db, o.number);
      const room = round2(d.total_gross - d.deposit.received);
      if (round2(b.amount) > room) throw new HttpError(400, `Le montant dépasse le total restant de la commande (${room.toFixed(2)} €)`);
      await db.query(
        `INSERT INTO payments (brand_id, party_id, order_id, received_on, amount, method, bank_ref, created_by)
         VALUES (app_brand(), $1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, $6, app_user())`,
        [o.party_id, o.id, b.receivedOn ?? null, round2(b.amount), b.method ?? null, b.bankRef ?? null]);
      await audit(db, 'sales_order', o.id, 'deposit', { amount: round2(b.amount), method: b.method });
      return orderDetail(db, o.number);
    });
    return reply.code(201).send(detail);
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
    const detail = await withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      const s = await prepareShipment(db, o, b);
      return { shipment: s.number, order: await orderDetail(db, o.number) };
    });
    return reply.code(201).send(detail);
  });

  app.get('/shipments/:number', { preHandler: need('view', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => shipmentDetail(db, (req.params as { number: string }).number)));

  // Le dépôt confirme ce qui est parti (à l'écran, ou demain par le fichier retour du logisticien).
  app.post('/shipments/:number/confirm', { preHandler: need('edit', 'sales') }, async (req) => {
    const b = confirmInput.parse(req.body ?? {});
    return withContext(ctx(req), async (db) => orderDetail(db, await confirmShipment(db, (req.params as { number: string }).number, b)));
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
    const detail = await withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      const s = await prepareShipment(db, o, { lines: b.lines, carrier: b.carrier });
      await confirmShipment(db, s.number, { shippedOn: b.shippedOn, tracking: b.tracking });
      return orderDetail(db, o.number);
    });
    return reply.code(201).send(detail);
  });

  // Facturer : tout ce qui est parti et pas encore facturé, au prix de la commande.
  // Échéances selon les conditions de paiement ; les acomptes reçus sur la commande sont affectés d'office.
  app.post('/orders/:number/invoice', { preHandler: need('edit', 'invoicing') }, async (req, reply) => {
    const detail = await withContext(ctx(req), async (db) => {
      const o = await lockOrder(db, (req.params as { number: string }).number);
      const lines = (await db.query<{ id: string; product_id: string; qty_shipped: string; unit_price: string; discount_percent: string; vat_rate: string }>(
        `SELECT sl.id, ol.product_id, sl.qty_shipped, ol.unit_price, ol.discount_percent, ol.vat_rate
         FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id JOIN sales_order_lines ol ON ol.id = sl.order_line_id
         WHERE s.order_id = $1 AND s.status = 'shipped' AND sl.qty_shipped > 0
           AND NOT EXISTS (SELECT 1 FROM invoice_lines il WHERE il.shipment_line_id = sl.id)
         ORDER BY ol.seq`, [o.id])).rows;
      if (!lines.length) throw new HttpError(409, 'Rien à facturer : aucun envoi parti en attente de facture');
      const inv = (await db.query<{ id: string; number: string; issued_on: string }>(
        `INSERT INTO invoices (brand_id, number, party_id, order_id, status, created_by)
         VALUES (app_brand(), next_number('invoice', 'FA'), $1, $2, 'issued', app_user()) RETURNING id, number, issued_on`,
        [o.party_id, o.id])).rows[0]!;
      const byRate = new Map<number, number>();
      let net = 0;
      for (const l of lines) {
        const amount = lineAmount(Number(l.qty_shipped), Number(l.unit_price), Number(l.discount_percent));
        await db.query(`INSERT INTO invoice_lines (brand_id, invoice_id, shipment_line_id, product_id, qty, unit_price, discount_percent, vat_rate, amount_net)
                        VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8)`,
          [inv.id, l.id, l.product_id, l.qty_shipped, l.unit_price, l.discount_percent, l.vat_rate, amount]);
        net += amount;
        byRate.set(Number(l.vat_rate), (byRate.get(Number(l.vat_rate)) ?? 0) + amount);
      }
      const tax = round2([...byRate].reduce((s, [rate, base]) => s + round2(base * rate / 100), 0));
      const gross = round2(net + tax);
      await db.query('UPDATE invoices SET total_net = $2, total_tax = $3, total_gross = $4 WHERE id = $1', [inv.id, round2(net), tax, gross]);

      // Échéances : conditions de la commande, sinon du client, sinon 30 jours date de facture.
      const terms = (await db.query<{ percent: string; due_on: string }>(
        `SELECT i.percent, (CASE i.basis
                  WHEN 'order' THEN o.ordered_on + i.days
                  WHEN 'end_of_month' THEN (date_trunc('month', $2::date + i.days) + interval '1 month - 1 day')::date
                  ELSE $2::date + i.days END)::text AS due_on
         FROM sales_orders o JOIN parties p ON p.id = o.party_id
         JOIN payment_term_installments i ON i.term_id = COALESCE(o.payment_term_id, p.payment_term_id)
         WHERE o.id = $1 ORDER BY i.seq`, [o.id, inv.issued_on])).rows;
      const plan = terms.length ? terms : (await db.query<{ percent: string; due_on: string }>(`SELECT 100 AS percent, ($1::date + 30)::text AS due_on`, [inv.issued_on])).rows;
      let left = gross;
      for (const [k, t] of plan.entries()) {
        const amount = k === plan.length - 1 ? round2(left) : round2(gross * Number(t.percent) / 100);
        left = round2(left - amount);
        await db.query('INSERT INTO invoice_installments (invoice_id, brand_id, seq, due_on, amount) VALUES ($1, app_brand(), $2, $3, $4)',
          [inv.id, k + 1, t.due_on, amount]);
      }
      await db.query('UPDATE invoices SET due_on = (SELECT MAX(due_on) FROM invoice_installments WHERE invoice_id = $1) WHERE id = $1', [inv.id]);

      // Acomptes reçus sur la commande et pas encore affectés : déduits de cette facture.
      let due = gross;
      const deposits = (await db.query<{ payment_id: string; unallocated: string }>(
        `SELECT b.payment_id, b.unallocated FROM payment_balances b JOIN payments p ON p.id = b.payment_id
         WHERE b.order_id = $1 AND b.unallocated > 0 ORDER BY p.received_on, p.id`, [o.id])).rows;
      for (const d of deposits) {
        if (due <= 0) break;
        const take = round2(Math.min(due, Number(d.unallocated)));
        await db.query('INSERT INTO payment_allocations (payment_id, brand_id, invoice_id, amount) VALUES ($1, app_brand(), $2, $3)', [d.payment_id, inv.id, take]);
        due = round2(due - take);
      }
      await audit(db, 'invoice', inv.id, 'issue', { order: o.number, total_net: round2(net), deposit_applied: round2(gross - due) });
      return invoiceDetail(db, inv.number);
    });
    return reply.code(201).send(detail);
  });
}
