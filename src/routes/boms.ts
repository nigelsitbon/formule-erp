import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { HttpError } from '../errors.js';
import { allows } from '../permissions.js';
import { withContext } from '../db/pool.js';

const num = z.coerce.number();

// Chiffrage d'une nomenclature en cours de saisie : rien n'est enregistré.
// Le prix d'un composant dépend de la quantité achetée pour la série (paliers du devis fournisseur).
const previewSchema = z.object({
  processingCost: num.nonnegative().default(0),
  outputQty: num.positive().default(1),
  batchQty: num.positive().default(1000),
  lines: z.array(z.object({ componentSku: z.string(), qty: num.nonnegative(), scrapPct: num.min(0).max(100).default(0) })),
});

export function registerBoms(app: FastifyInstance, { ctx, need }: Guards) {
  app.get('/boms', { preHandler: need('view', 'production', 'costs') }, async (req) => {
    const seeCosts = allows(req.access!.permissions, 'costs', 'view');
    return withContext(ctx(req), async (db) =>
      (await db.query(
        `SELECT b.id, p.sku, p.name AS product_name, b.name, b.version, s.code AS subcontractor, s.name AS subcontractor_name,
                (SELECT COUNT(*) FROM bom_lines l WHERE l.bom_id = b.id)::int AS line_count,
                ROUND(c.unit_cost, 4) AS unit_cost, c.missing_prices
         FROM boms b JOIN products p ON p.id = b.product_id JOIN bom_costs c ON c.bom_id = b.id
         LEFT JOIN parties s ON s.id = b.subcontractor_id
         WHERE b.active ORDER BY p.sku, s.code`)).rows
        .map(({ unit_cost, missing_prices, ...r }) => (seeCosts ? { ...r, unit_cost, missing_prices } : r)));
  });

  // Une nomenclature existante, pour en repartir (nouvelle version ou autre façonnier).
  app.get('/boms/:id', { preHandler: need('view', 'production', 'costs') }, async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    return withContext(ctx(req), async (db) => {
      const bom = (await db.query(
        `SELECT b.id, p.sku, b.name, b.version, s.code AS subcontractor, b.processing_cost, b.output_qty, b.notes,
                (SELECT json_agg(json_build_object('sku', c.sku, 'name', c.name, 'qty', l.qty, 'unit', l.unit, 'scrapPct', l.scrap_pct) ORDER BY c.sku)
                   FROM bom_lines l JOIN products c ON c.id = l.component_id WHERE l.bom_id = b.id) AS lines
         FROM boms b JOIN products p ON p.id = b.product_id LEFT JOIN parties s ON s.id = b.subcontractor_id
         WHERE b.id = $1`, [id])).rows[0];
      if (!bom) throw new HttpError(404, 'Nomenclature inconnue');
      if (!allows(req.access!.permissions, 'costs', 'view')) delete bom.processing_cost;
      return bom;
    });
  });

  app.post('/boms/preview', { preHandler: need('view', 'production', 'costs') }, async (req) => {
    const b = previewSchema.parse(req.body);
    const p = req.access!.permissions;
    const seePrices = allows(p, 'costs', 'view') || allows(p, 'purchasing', 'view');
    const seeCosts = allows(p, 'costs', 'view');
    return withContext(ctx(req), async (db) => {
      const lines = [];
      let components = 0;
      let missing = 0;
      let expired = 0;
      for (const l of b.lines) {
        const perUnit = (l.qty * (1 + l.scrapPct / 100)) / b.outputQty;
        const buyQty = perUnit * b.batchQty;
        const r = (await db.query(
          `SELECT c.sku, c.name, c.kind, ps.id AS ps_id, v.code AS vendor, v.name AS vendor_name, ps.source, ps.source_ref,
                  ps.quoted_on, ps.valid_until, ps.moq, ps.valid_until < CURRENT_DATE AS expired,
                  CASE WHEN ps.id IS NULL THEN NULL ELSE supplier_price(ps.id, $2) END AS unit_price,
                  EXISTS (SELECT 1 FROM supplier_price_breaks pb WHERE pb.product_supplier_id = ps.id) AS has_breaks
           FROM products c
           LEFT JOIN product_suppliers ps ON ps.product_id = c.id AND ps.is_default
           LEFT JOIN parties v ON v.id = ps.vendor_id
           WHERE c.sku = $1`, [l.componentSku, buyQty])).rows[0];
        if (!r) { lines.push({ sku: l.componentSku, found: false }); continue; }
        const price = r.unit_price === null ? null : Number(r.unit_price);
        const amount = price === null ? 0 : perUnit * price;
        components += amount;
        if (price === null) missing += 1;
        if (r.expired) expired += 1;
        const { ps_id: _ps, unit_price: _u, ...info } = r;
        lines.push({
          ...info, found: true, buy_qty: Math.round(buyQty * 100) / 100,
          below_moq: r.moq !== null && buyQty < Number(r.moq),
          ...(seePrices ? { unit_price: price, amount: Math.round(amount * 10000) / 10000 } : {}),
        });
      }
      return {
        lines,
        missing_prices: missing,
        expired_prices: expired,
        ...(seeCosts ? {
          components_cost: Math.round(components * 10000) / 10000,
          processing_cost: b.processingCost,
          unit_cost: Math.round((components + b.processingCost) * 10000) / 10000,
          batch_cost: Math.round((components + b.processingCost) * b.batchQty * 100) / 100,
        } : {}),
      };
    });
  });
}
