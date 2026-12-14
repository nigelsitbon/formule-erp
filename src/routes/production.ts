import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { HttpError } from '../errors.js';
import { withContext } from '../db/pool.js';
import { ensureLot, partyId, productId, subcontractorLocation } from './catalogue.js';

const num = z.coerce.number();

// Ordre de fabrication chez un façonnier, sur le modèle de l'OF papier de LSDS Lab :
// quantité prévue, composants à envoyer, puis quantité réelle, lot du produit fini et lots consommés.
// La clôture enregistre la sortie des composants ET l'entrée du produit fini dans la même transaction
// (dans BC, la consommation était saisie en moyenne 4 jours après la sortie).
export function registerProduction(app: FastifyInstance, { ctx, need }: Guards) {
  app.post('/production-orders', { preHandler: need('edit', 'production') }, async (req, reply) => {
    const o = z.object({
      productSku: z.string(), subcontractorCode: z.string(), qty: num.positive(),
      plannedStart: z.string().date().optional(), notes: z.string().optional(),
    }).parse(req.body);
    const row = await withContext(ctx(req), async (db) => {
      const pid = await productId(db, o.productSku);
      const sid = await partyId(db, o.subcontractorCode, 'subcontractor');
      const bom = (await db.query<{ id: string; output_qty: string }>(
        `SELECT id, output_qty FROM boms WHERE product_id = $1 AND active
         ORDER BY (subcontractor_id = $2) DESC NULLS LAST LIMIT 1`, [pid, sid])).rows[0];
      if (!bom) throw new HttpError(400, `Pas de nomenclature active pour ${o.productSku}`);
      const loc = await subcontractorLocation(db, sid);
      const number = (await db.query<{ n: string }>(`SELECT next_number('production_order', 'OF') AS n`)).rows[0]!.n;
      const po = (await db.query<{ id: string }>(
        `INSERT INTO production_orders (brand_id, number, product_id, bom_id, subcontractor_id, location_id, qty_planned, planned_start, notes, created_by)
         VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, app_user()) RETURNING id`,
        [number, pid, bom.id, sid, loc, o.qty, o.plannedStart ?? null, o.notes ?? null])).rows[0]!;
      await db.query(
        `INSERT INTO production_order_lines (brand_id, production_order_id, component_id, unit, qty_planned)
         SELECT app_brand(), $1, l.component_id, l.unit, ROUND(l.qty * (1 + l.scrap_pct / 100) * $2 / $3, 4)
         FROM bom_lines l WHERE l.bom_id = $4`, [po.id, o.qty, bom.output_qty, bom.id]);
      await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action) VALUES (app_brand(), app_user(), 'production_order', $1, 'create')`, [po.id]);
      return { id: po.id, number };
    });
    return reply.code(201).send(row);
  });

  app.get('/production-orders/:number', { preHandler: need('view', 'production') }, async (req) => {
    const { number } = req.params as { number: string };
    return withContext(ctx(req), async (db) => {
      const po = (await db.query(
        `SELECT o.id, o.number, o.status, p.sku, p.name, s.code AS subcontractor, l.code AS location,
                o.qty_planned, o.qty_produced, lo.code AS lot, o.planned_start, o.finished_on
         FROM production_orders o JOIN products p ON p.id = o.product_id JOIN parties s ON s.id = o.subcontractor_id
         JOIN locations l ON l.id = o.location_id LEFT JOIN lots lo ON lo.id = o.lot_id WHERE o.number = $1`, [number])).rows[0];
      if (!po) throw new HttpError(404, `OF inconnu : ${number}`);
      // Disponible chez le façonnier, pour voir avant d'envoyer l'OF s'il manque un composant
      const lines = (await db.query(
        `SELECT p.sku, p.name, x.unit, x.qty_planned, x.qty_consumed, lo.code AS lot,
                COALESCE((SELECT SUM(qty) FROM stock_levels s WHERE s.product_id = x.component_id AND s.location_id = $2), 0) AS available
         FROM production_order_lines x JOIN products p ON p.id = x.component_id LEFT JOIN lots lo ON lo.id = x.lot_id
         WHERE x.production_order_id = $1 ORDER BY p.sku`, [po.id, (await db.query('SELECT location_id FROM production_orders WHERE id = $1', [po.id])).rows[0].location_id])).rows
        .map((l) => ({ ...l, shortage: Math.max(0, Number(l.qty_planned) - Number(l.available)) }));
      return { ...po, lines };
    });
  });

  app.post('/production-orders/:number/send', { preHandler: need('edit', 'production') }, async (req) => {
    const { number } = req.params as { number: string };
    return withContext(ctx(req), async (db) => {
      const r = await db.query(`UPDATE production_orders SET status = 'sent' WHERE number = $1 AND status = 'draft' RETURNING number, status`, [number]);
      if (!r.rowCount) throw new HttpError(409, `L'OF ${number} n'est pas en brouillon`);
      return r.rows[0];
    });
  });

  app.post('/production-orders/:number/complete', { preHandler: need('edit', 'production') }, async (req) => {
    const { number } = req.params as { number: string };
    const c = z.object({
      qtyProduced: num.positive(),
      lotCode: z.string().min(1),
      finishedOn: z.string().date(),
      // Par défaut, consommation théorique au prorata de la quantité réelle ; on corrige ligne par ligne si besoin.
      lines: z.array(z.object({ componentSku: z.string(), qtyConsumed: num.nonnegative().optional(), lotCode: z.string().optional() })).default([]),
    }).parse(req.body);
    return withContext(ctx(req), async (db) => {
      const po = (await db.query<{ id: string; product_id: string; location_id: string; qty_planned: string; status: string }>(
        'SELECT id, product_id, location_id, qty_planned, status FROM production_orders WHERE number = $1 FOR UPDATE', [number])).rows[0];
      if (!po) throw new HttpError(404, `OF inconnu : ${number}`);
      if (po.status === 'done' || po.status === 'cancelled') throw new HttpError(409, `L'OF ${number} est déjà clos`);
      const ratio = c.qtyProduced / Number(po.qty_planned);
      const lines = (await db.query<{ id: string; component_id: string; sku: string; qty_planned: string; lot_tracked: boolean }>(
        `SELECT x.id, x.component_id, p.sku, x.qty_planned, p.lot_tracked FROM production_order_lines x
         JOIN products p ON p.id = x.component_id WHERE x.production_order_id = $1`, [po.id])).rows;
      for (const l of lines) {
        const given = c.lines.find((g) => g.componentSku === l.sku);
        const consumed = given?.qtyConsumed ?? Math.round(Number(l.qty_planned) * ratio * 10000) / 10000;
        const lot = given?.lotCode ? await ensureLot(db, l.component_id, given.lotCode) : null;
        await db.query('UPDATE production_order_lines SET qty_consumed = $2, lot_id = $3 WHERE id = $1', [l.id, consumed, lot]);
        if (consumed > 0) {
          await db.query(
            `INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, source_type, source_id, occurred_at, created_by)
             VALUES (app_brand(), $1, $2, $3, $4, 'consumption', 'production_order', $5, $6::date, app_user())`,
            [l.component_id, po.location_id, lot, -consumed, po.id, c.finishedOn]);
        }
      }
      const lot = await ensureLot(db, po.product_id, c.lotCode, c.finishedOn);
      await db.query(
        `INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, source_type, source_id, occurred_at, created_by)
         VALUES (app_brand(), $1, $2, $3, $4, 'production_in', 'production_order', $5, $6::date, app_user())`,
        [po.product_id, po.location_id, lot, c.qtyProduced, po.id, c.finishedOn]);
      await db.query(`UPDATE production_orders SET status = 'done', qty_produced = $2, lot_id = $3, finished_on = $4 WHERE id = $1`,
        [po.id, c.qtyProduced, lot, c.finishedOn]);
      await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action) VALUES (app_brand(), app_user(), 'production_order', $1, 'complete')`, [po.id]);
      return { number, status: 'done', lot: c.lotCode, qtyProduced: c.qtyProduced };
    });
  });
}
