import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { HttpError } from '../errors.js';
import { allows } from '../permissions.js';
import { withContext } from '../db/pool.js';
import { loadSettings } from '../brand-settings.js';
import { CostEngine } from '../costing.js';

const num = z.coerce.number();

// Chiffrage d'une nomenclature en cours de saisie : rien n'est enregistré.
// Le prix d'un composant dépend de la quantité achetée pour la série (paliers du devis fournisseur).
const previewSchema = z.object({
  productSku: z.string().optional(),
  processingCost: num.nonnegative().default(0),
  outputQty: num.positive().default(1),
  batchQty: num.positive().default(1000),
  lines: z.array(z.object({ componentSku: z.string(), qty: num.nonnegative(), scrapPct: num.min(0).max(100).default(0) })),
});

export function registerBoms(app: FastifyInstance, { ctx, need }: Guards) {
  app.get('/boms', { preHandler: need('view', 'production', 'costs') }, async (req) => {
    const seeCosts = allows(req.access!.permissions, 'costs', 'view');
    return withContext(ctx(req), async (db) => {
      const engine = seeCosts ? await CostEngine.load(db, await loadSettings(db)) : null;
      const rows = (await db.query(
        `SELECT b.id, p.id AS product_id, p.sku, p.name AS product_name, p.kind::text AS kind, b.name, b.version, s.code AS subcontractor, s.name AS subcontractor_name,
                b.processing_cost, b.output_qty, (SELECT COUNT(*) FROM bom_lines l WHERE l.bom_id = b.id)::int AS line_count
         FROM boms b JOIN products p ON p.id = b.product_id LEFT JOIN parties s ON s.id = b.subcontractor_id
         WHERE b.active ORDER BY p.sku, s.code`)).rows;
      return rows.map(({ product_id, processing_cost, output_qty, ...r }) => {
        if (!engine) return r;
        const bom = engine.boms.get(product_id)!.find((x) => x.id === r.id)!;
        const c = engine.bomCost(bom, engine.settings.costing.defaultBatch);
        return { ...r, unit_cost: c.unit === null ? null : Math.round(c.unit * 10000) / 10000, missing_prices: c.missing, expired_prices: c.expired };
      });
    });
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
      const engine = await CostEngine.load(db, await loadSettings(db));
      const product = b.productSku ? engine.bySku.get(b.productSku) : undefined;
      const known = b.lines.map((l) => engine.bySku.get(l.componentSku));
      const cycle = product ? engine.findCycle(product.id, known.filter((a) => a).map((a) => a!.id)) : null;
      if (cycle) return { cycle, lines: [], missing_prices: 0, expired_prices: 0 };
      const bom = { output: b.outputQty, processing: b.processingCost, lines: [] as { componentId: string; qty: number; scrapPct: number }[] };
      const lines = b.lines.map((l, i) => {
        const a = known[i];
        if (!a) return { sku: l.componentSku, found: false };
        const line = { componentId: a.id, qty: l.qty, scrapPct: l.scrapPct };
        bom.lines.push(line);
        const per = engine.perUnit(bom, line);
        const buyQty = per * b.batchQty;
        const c = engine.productCost(a.id, buyQty);
        const base = { sku: a.sku, name: a.name, kind: a.kind, unit: a.unit, found: true, buy_qty: Math.round(buyQty * 100) / 100 };
        let origin: Record<string, unknown>;
        if (c.via === 'bom') {
          const sub = engine.boms.get(a.id)!.find((x) => x.id === c.bomId)!;
          origin = { source: 'bom', vendor: sub.subcontractor, vendor_name: sub.subcontractorName ?? 'Fabriqué', expired: c.expired > 0, below_moq: false,
            missing_inside: c.missing };
        } else {
          const s = engine.suppliers.get(a.id);
          origin = s ? { source: s.source, vendor: s.vendor, vendor_name: s.vendorName, source_ref: s.sourceRef, quoted_on: s.quotedOn, valid_until: s.validUntil,
            expired: s.expired, expiring_soon: s.expiringSoon, moq: s.moq, below_moq: s.moq !== null && buyQty < s.moq, has_breaks: s.breaks.length > 0 }
            : { source: null, vendor: null, expired: false, below_moq: false };
        }
        return { ...base, ...origin,
          ...(seePrices ? { unit_price: c.unit === null ? null : Math.round(c.unit * 10000) / 10000,
            amount: c.unit === null ? 0 : Math.round(per * c.unit * 10000) / 10000 } : {}) };
      });
      const total = engine.bomCost(bom, b.batchQty);
      return {
        lines,
        missing_prices: total.missing,
        expired_prices: total.expired,
        ...(seeCosts ? {
          components_cost: Math.round(((total.unit ?? 0) - b.processingCost) * 10000) / 10000,
          processing_cost: b.processingCost,
          unit_cost: Math.round((total.unit ?? 0) * 10000) / 10000,
          batch_cost: Math.round((total.unit ?? 0) * b.batchQty * 100) / 100,
        } : {}),
      };
    });
  });
}
