import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { removeStock } from '../stock.js';
import { idempotent } from '../idempotency.js';
import { HttpError } from '../errors.js';
import { allows } from '../permissions.js';
import { withContext } from '../db/pool.js';
import { loadSettings, suggestedPrice } from '../brand-settings.js';
import { CostEngine } from '../costing.js';

// Résolutions par code métier : l'utilisateur parle en SKU et en codes, jamais en identifiants.
export async function productId(db: pg.PoolClient, sku: string): Promise<string> {
  // Le code actuel d'abord, sinon l'ancienne référence (codes repris d'un ancien système).
  const r = await db.query<{ id: string }>('SELECT id FROM products WHERE sku = $1 OR lower(legacy_ref) = lower($1) ORDER BY (sku = $1) DESC LIMIT 1', [sku]);
  if (!r.rows[0]) throw new HttpError(404, `Produit inconnu : ${sku}`);
  return r.rows[0].id;
}

export async function partyId(db: pg.PoolClient, code: string, role?: string): Promise<string> {
  const r = await db.query<{ id: string; roles: string[] }>('SELECT id, roles::text[] AS roles FROM parties WHERE code = $1', [code]);
  const p = r.rows[0];
  if (!p) throw new HttpError(404, `Tiers inconnu : ${code}`);
  if (role && !p.roles.includes(role)) throw new HttpError(400, `${code} n'a pas le rôle ${role}`);
  return p.id;
}

export async function channelId(db: pg.PoolClient, code: string): Promise<string> {
  const r = await db.query<{ id: string }>('SELECT id FROM channels WHERE code = $1', [code]);
  if (!r.rows[0]) throw new HttpError(404, `Canal inconnu : ${code}`);
  return r.rows[0].id;
}

// Le stock posé chez un façonnier vit dans un emplacement à son nom, créé à la première utilisation.
export async function subcontractorLocation(db: pg.PoolClient, partyIdValue: string): Promise<string> {
  const found = await db.query<{ id: string }>(`SELECT id FROM locations WHERE party_id = $1 AND kind = 'subcontractor'`, [partyIdValue]);
  if (found.rows[0]) return found.rows[0].id;
  const r = await db.query<{ id: string }>(
    `INSERT INTO locations (brand_id, code, name, kind, party_id)
     SELECT app_brand(), 'FAC-' || code, 'Chez ' || name, 'subcontractor', id FROM parties WHERE id = $1
     RETURNING id`, [partyIdValue]);
  return r.rows[0]!.id;
}

const num = z.coerce.number();

export async function upsertBom(db: pg.PoolClient, b: z.infer<typeof bomSchema>): Promise<{ id: string; version: number }> {
  const pid = await productId(db, b.productSku);
  const sid = b.subcontractorCode ? await partyId(db, b.subcontractorCode, 'subcontractor') : null;
  // Nouvelle version : l'ancienne nomenclature active du même façonnier est archivée, jamais modifiée.
  await db.query(`UPDATE boms SET active = false WHERE product_id = $1 AND subcontractor_id IS NOT DISTINCT FROM $2 AND active`, [pid, sid]);
  const bom = (await db.query<{ id: string; version: number }>(
    `INSERT INTO boms (brand_id, product_id, version, name, subcontractor_id, processing_cost, output_qty, notes)
     VALUES (app_brand(), $1, (SELECT COALESCE(MAX(version), 0) + 1 FROM boms WHERE product_id = $1), $2, $3, $4, $5, $6)
     RETURNING id, version`,
    [pid, b.name ?? null, sid, b.processingCost, b.outputQty, b.notes ?? null])).rows[0]!;
  for (const l of b.lines) {
    await db.query(
      `INSERT INTO bom_lines (bom_id, brand_id, component_id, qty, unit, scrap_pct) VALUES ($1, app_brand(), $2, $3, $4, $5)`,
      [bom.id, await productId(db, l.componentSku), l.qty, l.unit, l.scrapPct]);
  }
  return bom;
}

export const bomSchema = z.object({
  productSku: z.string(),
  subcontractorCode: z.string().optional(),
  name: z.string().optional(),
  processingCost: num.nonnegative().default(0),
  outputQty: num.positive().default(1),
  notes: z.string().optional(),
  lines: z.array(z.object({
    componentSku: z.string(),
    qty: num.positive(),
    unit: z.string().default('u'),
    scrapPct: num.min(0).max(100).default(0),
  })).min(1),
});

export const supplierSchema = z.object({
  vendorCode: z.string(),
  vendorRef: z.string().optional(),
  vendorDescription: z.string().optional(),
  unitPrice: num.nonnegative(),
  moq: num.positive().optional(),
  packaging: z.string().optional(),
  isDefault: z.boolean().default(true),
  // D'où vient le prix : saisi à la main, devis fournisseur (avec validité) ou facture.
  source: z.enum(['manual', 'quote', 'invoice']).default('manual'),
  sourceRef: z.string().optional(),
  quotedOn: z.string().date().optional(),
  validUntil: z.string().date().optional(),
  breaks: z.array(z.object({ minQty: num.positive(), unitPrice: num.nonnegative() })).optional(),
});

export async function addSupplier(db: pg.PoolClient, sku: string, s: z.infer<typeof supplierSchema>) {
  const pid = await productId(db, sku);
  const vid = await partyId(db, s.vendorCode, 'vendor');
  if (s.isDefault) await db.query('UPDATE product_suppliers SET is_default = false WHERE product_id = $1', [pid]);
  const row = (await db.query<{ id: string; unit_price: string }>(
    `INSERT INTO product_suppliers (brand_id, product_id, vendor_id, vendor_ref, vendor_description, unit_price, moq, packaging, is_default,
                                    source, source_ref, quoted_on, valid_until, updated_by)
     VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, app_user())
     ON CONFLICT (product_id, vendor_id, vendor_ref) DO UPDATE
       SET unit_price = EXCLUDED.unit_price, moq = EXCLUDED.moq, packaging = EXCLUDED.packaging,
           vendor_description = EXCLUDED.vendor_description, is_default = EXCLUDED.is_default,
           source = EXCLUDED.source, source_ref = EXCLUDED.source_ref, quoted_on = EXCLUDED.quoted_on,
           valid_until = EXCLUDED.valid_until, updated_at = now(), updated_by = EXCLUDED.updated_by
     RETURNING id, unit_price`,
    [pid, vid, s.vendorRef ?? '', s.vendorDescription ?? null, s.unitPrice, s.moq ?? null, s.packaging ?? null, s.isDefault,
      s.source, s.sourceRef ?? null, s.quotedOn ?? null, s.validUntil ?? null])).rows[0]!;
  // Les paliers suivent le prix : un nouveau devis remplace les paliers de l'ancien.
  if (s.breaks) {
    await db.query('DELETE FROM supplier_price_breaks WHERE product_supplier_id = $1', [row.id]);
    for (const b of s.breaks) {
      await db.query(`INSERT INTO supplier_price_breaks (brand_id, product_supplier_id, min_qty, unit_price) VALUES (app_brand(), $1, $2, $3)`,
        [row.id, b.minQty, b.unitPrice]);
    }
  }
  return row;
}

export async function setChannelPrice(db: pg.PoolClient, channelCode: string, sku: string, unitPrice: number, validFrom?: string) {
  await db.query(
    `INSERT INTO channel_prices (brand_id, channel_id, product_id, unit_price, valid_from)
     VALUES (app_brand(), $1, $2, $3, COALESCE($4::date, CURRENT_DATE))
     ON CONFLICT (channel_id, product_id, valid_from) DO UPDATE SET unit_price = EXCLUDED.unit_price`,
    [await channelId(db, channelCode), await productId(db, sku), unitPrice, validFrom ?? null]);
}

export function registerCatalogue(app: FastifyInstance, { auth, ctx, need }: Guards) {
  app.get('/channels', { preHandler: auth }, async (req) =>
    withContext(ctx(req), async (db) => (await db.query('SELECT id, code, name FROM channels ORDER BY code')).rows));

  app.post('/channels', { preHandler: need('edit', 'settings') }, async (req, reply) => {
    const c = z.object({ code: z.string().regex(/^[A-Z0-9_-]{2,20}$/), name: z.string().min(1) }).parse(req.body);
    const row = await withContext(ctx(req), async (db) =>
      (await db.query('INSERT INTO channels (brand_id, code, name) VALUES (app_brand(), $1, $2) RETURNING id, code, name', [c.code, c.name])).rows[0]);
    return reply.code(201).send(row);
  });

  app.get('/locations', { preHandler: need('view', 'stock', 'production', 'purchasing') }, async (req) =>
    withContext(ctx(req), async (db) =>
      (await db.query(`SELECT l.id, l.code, l.name, l.kind, p.code AS party FROM locations l
                       LEFT JOIN parties p ON p.id = l.party_id ORDER BY l.code`)).rows));

  app.post('/locations', { preHandler: need('edit', 'stock', 'settings') }, async (req, reply) => {
    const l = z.object({
      code: z.string().min(1), name: z.string().min(1),
      kind: z.enum(['warehouse', 'subcontractor', 'consignment', 'defective', 'transit', 'store', 'web']),
      partyCode: z.string().optional(),
    }).parse(req.body);
    const row = await withContext(ctx(req), async (db) =>
      (await db.query(`INSERT INTO locations (brand_id, code, name, kind, party_id) VALUES (app_brand(), $1, $2, $3, $4) RETURNING id, code, name, kind`,
        [l.code, l.name, l.kind, l.partyCode ? await partyId(db, l.partyCode) : null])).rows[0]);
    return reply.code(201).send(row);
  });

  app.post('/products/:sku/suppliers', { preHandler: need('edit', 'purchasing') }, async (req, reply) => {
    const { sku } = req.params as { sku: string };
    const s = supplierSchema.parse(req.body);
    return reply.code(201).send(await withContext(ctx(req), (db) => addSupplier(db, sku, s)));
  });

  app.post('/boms', { preHandler: need('edit', 'production') }, async (req, reply) => {
    const b = bomSchema.parse(req.body);
    return reply.code(201).send(await withContext(ctx(req), async (db) => {
      // Un coffret peut contenir des produits finis, mais jamais lui-même, même par un détour.
      const engine = await CostEngine.load(db, await loadSettings(db));
      const product = engine.bySku.get(b.productSku);
      const ids = b.lines.map((l) => engine.bySku.get(l.componentSku)?.id).filter((x): x is string => !!x);
      const loop = product && engine.findCycle(product.id, ids);
      if (loop) throw new HttpError(400, `${b.productSku} ne peut pas contenir ${loop} : ${loop} contient déjà ${b.productSku}.`);
      return upsertBom(db, b);
    }));
  });

  app.put('/channel-prices', { preHandler: need('edit', 'sale_prices') }, async (req, reply) => {
    const p = z.object({ channelCode: z.string(), productSku: z.string(), unitPrice: num.nonnegative(),
      validFrom: z.string().date().optional() }).parse(req.body);
    await withContext(ctx(req), (db) => setChannelPrice(db, p.channelCode, p.productSku, p.unitPrice, p.validFrom));
    return reply.code(204).send();
  });

  // Fiche produit : ce que montrait le classeur Excel, calculé. Coût de revient par façonnier,
  // prix par canal et ratio prix / coût (le "coef" que les marques suivent).
  app.get('/products/:sku', { preHandler: auth }, async (req) => {
    const { sku } = req.params as { sku: string };
    return withContext(ctx(req), async (db) => {
      const product = (await db.query(
        `SELECT id, sku, legacy_ref, name, kind, ean, range_name, volume, volume_unit, unit, lot_tracked, active FROM products
         WHERE sku = $1 OR lower(legacy_ref) = lower($1) ORDER BY (sku = $1) DESC LIMIT 1`, [sku])).rows[0];
      if (!product) throw new HttpError(404, `Produit inconnu : ${sku}`);
      // Chaque bloc n'est lu que si le rôle y a droit : un champ masqué n'existe pas dans la réponse.
      const p = req.access!.permissions;
      const seeCosts = allows(p, 'costs', 'view');
      const seeBuying = seeCosts || allows(p, 'purchasing', 'view');
      const seeComposition = seeCosts || allows(p, 'production', 'view');
      const suppliers = !seeBuying ? undefined : (await db.query(
        `SELECT v.code AS vendor, v.name AS vendor_name, ps.vendor_ref, ps.unit_price, ps.moq, ps.packaging, ps.is_default,
                ps.source, ps.source_ref, ps.quoted_on, ps.valid_until,
                (SELECT json_agg(json_build_object('minQty', b.min_qty, 'unitPrice', b.unit_price) ORDER BY b.min_qty)
                   FROM supplier_price_breaks b WHERE b.product_supplier_id = ps.id) AS breaks
         FROM product_suppliers ps JOIN parties v ON v.id = ps.vendor_id WHERE ps.product_id = $1 ORDER BY ps.is_default DESC`, [product.id])).rows;
      const settings = await loadSettings(db);
      const engine = seeComposition ? await CostEngine.load(db, settings) : null;
      const batch = settings.costing.defaultBatch;
      const boms = !seeComposition ? undefined : (await db.query(
        `SELECT b.id, b.version, b.name, s.code AS subcontractor, b.processing_cost, b.source, b.confidence,
                (SELECT json_agg(json_build_object('sku', p.sku, 'name', p.name, 'kind', p.kind, 'qty', l.qty, 'unit', l.unit,
                         'unitPrice', ps.unit_price) ORDER BY p.sku)
                   FROM bom_lines l JOIN products p ON p.id = l.component_id
                   LEFT JOIN product_suppliers ps ON ps.product_id = p.id AND ps.is_default
                  WHERE l.bom_id = b.id) AS lines
         FROM boms b LEFT JOIN parties s ON s.id = b.subcontractor_id
         WHERE b.product_id = $1 AND b.active ORDER BY s.code`, [product.id])).rows
        .map(({ processing_cost, lines, ...b }) => {
          if (!seeCosts) return { ...b, lines: (lines ?? []).map(({ unitPrice, ...l }: { unitPrice: unknown }) => (seeBuying ? { ...l, unitPrice } : l)) };
          const bom = engine!.boms.get(product.id)!.find((x) => x.id === b.id)!;
          const c = engine!.bomCost(bom, batch);
          // Prix de chaque composant au coût cumulé (un produit fini dans un coffret vaut son propre coût de revient)
          const priced = (lines ?? []).map((l: { sku: string; qty: number }) => {
            const a = engine!.bySku.get(l.sku)!;
            const pc = engine!.productCost(a.id, engine!.perUnit(bom, { qty: Number(l.qty), scrapPct: 0 }) * batch);
            return { ...l, unitPrice: pc.unit, priceFrom: pc.via };
          });
          return { ...b, processing_cost, components_cost: (c.unit ?? 0) - Number(processing_cost), unit_cost: c.unit, missing_prices: c.missing, recorded_prices: c.recorded ?? 0, lines: priced };
        });
      const refCost = seeCosts && engine && boms?.length ? engine.productCost(product.id, batch).unit : null;
      const prices = !allows(p, 'sale_prices', 'view') ? undefined : (await db.query(
        `SELECT DISTINCT ON (c.code) c.code AS channel, cp.unit_price, cp.valid_from
         FROM channel_prices cp JOIN channels c ON c.id = cp.channel_id
         WHERE cp.product_id = $1 AND cp.valid_from <= CURRENT_DATE ORDER BY c.code, cp.valid_from DESC`, [product.id])).rows
        .map((x) => (seeCosts ? { ...x, ratio: refCost ? Math.round((Number(x.unit_price) / refCost) * 100) / 100 : null,
          suggested: suggestedPrice(settings.pricing.channels[x.channel], refCost) } : x));
      const stock = !allows(p, 'stock', 'view') ? undefined : (await db.query(
        `SELECT l.code AS location, lo.code AS lot, s.qty FROM stock_levels s JOIN locations l ON l.id = s.location_id
         LEFT JOIN lots lo ON lo.id = s.lot_id WHERE s.product_id = $1 AND s.qty <> 0 ORDER BY l.code, lo.code`, [product.id])).rows;
      if (seeCosts) {
        await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action) VALUES (app_brand(), app_user(), 'product', $1, 'view_costs')`, [product.id]);
      }
      // Coût d'achat réel : coût moyen pondéré des réceptions fournisseurs (vu seulement par qui voit les coûts).
      const avgCost = !seeCosts ? undefined : (await db.query<{ avg_cost: string | null }>('SELECT avg_cost FROM products WHERE id = $1', [product.id])).rows[0]!.avg_cost;
      return { product, suppliers, boms, prices, stock, ref_cost: refCost, avg_cost: avgCost };
    });
  });

  // Stock par emplacement (façonniers compris) et par lot
  app.get('/stock', { preHandler: need('view', 'stock') }, async (req) => {
    const q = z.object({ location: z.string().optional(), sku: z.string().optional() }).parse(req.query);
    return withContext(ctx(req), async (db) =>
      (await db.query(
        `SELECT p.sku, p.name, l.code AS location, lo.code AS lot, s.qty
         FROM stock_levels s JOIN products p ON p.id = s.product_id JOIN locations l ON l.id = s.location_id
         LEFT JOIN lots lo ON lo.id = s.lot_id
         WHERE s.qty <> 0 AND ($1::text IS NULL OR l.code = $1) AND ($2::text IS NULL OR p.sku = $2)
         ORDER BY p.sku, l.code, lo.code`, [q.location ?? null, q.sku ?? null])).rows);
  });

  // Mouvement manuel de stock. Deux natures, à ne pas confondre :
  //  - inventory : écart d'inventaire (en plus ou en moins), raison obligatoire, sans écriture comptable ;
  //  - loss : perte constatée (casse, vol, destruction), sortie seulement, avec la référence et la date du constat d'huissier.
  app.post('/stock/adjustments', { preHandler: need('edit', 'stock') }, async (req, reply) => {
    const a = z.object({ sku: z.string(), locationCode: z.string(), qty: num.refine((x) => x !== 0),
      lotCode: z.string().optional(), reason: z.string().min(3),
      type: z.enum(['inventory', 'loss']).default('inventory'),
      proofRef: z.string().min(1).optional(), proofDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })
      .refine((x) => x.type !== 'loss' || x.qty < 0, { message: 'Une perte est une sortie : quantité négative.' })
      .refine((x) => x.type !== 'loss' || (x.proofRef && x.proofDate), { message: 'Une perte doit être constatée : n° et date du procès-verbal obligatoires.' })
      .parse(req.body);
    return idempotent(req, reply, ctx(req), 201, async (db) => {
      const pid = await productId(db, a.sku);
      const loc = (await db.query<{ id: string }>('SELECT id FROM locations WHERE code = $1', [a.locationCode])).rows[0];
      if (!loc) throw new HttpError(404, `Emplacement inconnu : ${a.locationCode}`);
      const lot = a.lotCode ? await ensureLot(db, pid, a.lotCode) : null;
      const kind = a.type === 'loss' ? 'loss' : 'adjustment';
      // Une sortie passe par removeStock : verrou de l'article, pas de stock négatif, réservations libres ramenées au physique.
      if (a.qty < 0) {
        await removeStock(db, { productId: pid, locationId: loc.id, lotId: lot, qty: -a.qty, kind, reason: a.reason,
          proofRef: a.proofRef ?? null, proofDate: a.proofDate ?? null });
      } else {
        await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, proof_ref, proof_date, created_by)
                        VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, app_user())`,
          [pid, loc.id, lot, a.qty, kind, a.reason, a.proofRef ?? null, a.proofDate ?? null]);
      }
      return { ok: true };
    });
  });
}

export async function ensureLot(db: pg.PoolClient, pid: string, code: string, producedOn?: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO lots (brand_id, product_id, code, produced_on) VALUES (app_brand(), $1, $2, $3)
     ON CONFLICT (brand_id, product_id, code) DO UPDATE SET produced_on = COALESCE(lots.produced_on, EXCLUDED.produced_on)
     RETURNING id`, [pid, code, producedOn ?? null]);
  return r.rows[0]!.id;
}
