import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { KINDS } from '../brand-settings.js';

// Règles de gratuité de la marque (Paramètres > Gratuités). Tout le monde en vente les voit ;
// les modifier demande le droit de modifier les prix de vente. On ne supprime pas : on désactive,
// pour que les commandes passées gardent le nom de l'offre qui leur a été appliquée.

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
const ruleInput = z.object({
  name: z.string().trim().min(1, 'nom obligatoire'),
  description: z.string().trim().nullable().optional(),
  active: z.boolean().default(true),
  buyQty: z.number().int().positive('quantité achetée positive'),
  freeQty: z.number().int().positive('quantité offerte positive'),
  counting: z.enum(['per_article', 'combined']).default('per_article'),
  reward: z.enum(['same', 'cheapest', 'product']).default('same'),
  rewardProduct: z.string().nullable().optional(),
  repeat: z.boolean().default(true),
  maxFree: z.number().int().positive().nullable().optional(),
  minOrderAmount: z.number().nonnegative().nullable().optional(),
  channels: z.array(z.string()).default([]),
  customers: z.array(z.string()).default([]),
  countries: z.array(z.string().length(2).transform((s) => s.toUpperCase())).default([]),
  products: z.array(z.string()).default([]),
  ranges: z.array(z.string().trim().min(1)).default([]),
  kinds: z.array(z.enum(KINDS)).default([]),
  excludeProducts: z.array(z.string()).default([]),
  allowRoundUp: z.boolean().default(true),
  stackWithRules: z.boolean().default(false),
  stackWithDiscount: z.boolean().default(true),
  priority: z.number().int().default(100),
  validFrom: date,
  validTo: date,
}).refine((r) => r.reward !== 'product' || !!r.rewardProduct, { message: "choisissez l'article offert", path: ['rewardProduct'] })
  .refine((r) => !r.validFrom || !r.validTo || r.validFrom <= r.validTo, { message: 'la date de fin précède la date de début', path: ['validTo'] });

async function ids(db: pg.PoolClient, table: 'channels' | 'parties', values: string[], label: string) {
  if (!values.length) return [];
  const rows = (await db.query<{ id: string; v: string }>(`SELECT id, code AS v FROM ${table} WHERE upper(code) = ANY($1)`, [values.map((v) => v.toUpperCase())])).rows;
  const missing = values.filter((v) => !rows.some((r) => r.v.toUpperCase() === v.toUpperCase()));
  if (missing.length) throw new HttpError(404, `${label} inconnu : ${missing.join(', ')}`);
  return rows.map((r) => r.id);
}

async function productIds(db: pg.PoolClient, skus: string[]) {
  const out: string[] = [];
  for (const s of skus) {
    const p = (await db.query<{ id: string }>('SELECT id FROM products WHERE sku = $1 OR lower(legacy_ref) = lower($1) ORDER BY (sku = $1) DESC LIMIT 1', [s])).rows[0];
    if (!p) throw new HttpError(404, `Article inconnu : ${s}`);
    out.push(p.id);
  }
  return out;
}

const LIST = `SELECT r.id, r.name, r.description, r.active, r.buy_qty, r.free_qty, r.counting, r.reward, rp.sku AS reward_product, rp.name AS reward_product_name,
    r.repeat, r.max_free, r.min_order_amount::float8 AS min_order_amount, r.countries, r.ranges, r.kinds, r.stack_with_rules, r.stack_with_discount, r.priority,
    to_char(r.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(r.valid_to, 'YYYY-MM-DD') AS valid_to,
    ARRAY(SELECT code FROM channels c WHERE c.id = ANY(r.channel_ids) ORDER BY code) AS channels,
    ARRAY(SELECT code FROM parties p WHERE p.id = ANY(r.party_ids) ORDER BY code) AS customers,
    COALESCE((SELECT json_agg(json_build_object('sku', p.sku, 'name', p.name) ORDER BY p.sku) FROM products p WHERE p.id = ANY(r.product_ids)), '[]') AS products,
    COALESCE((SELECT json_agg(json_build_object('sku', p.sku, 'name', p.name) ORDER BY p.sku) FROM products p WHERE p.id = ANY(r.exclude_product_ids)), '[]') AS exclude_products,
    r.allow_round_up,
    (SELECT COUNT(DISTINCT l.order_id) FROM sales_order_lines l WHERE l.free_rule_id = r.id)::int AS orders
  FROM free_goods_rules r LEFT JOIN products rp ON rp.id = r.reward_product_id`;

const COLS = ['name', 'description', 'active', 'buy_qty', 'free_qty', 'counting', 'reward', 'reward_product_id', 'repeat', 'max_free', 'min_order_amount',
  'channel_ids', 'party_ids', 'countries', 'product_ids', 'ranges', 'kinds', 'stack_with_rules', 'stack_with_discount', 'priority', 'valid_from', 'valid_to', 'exclude_product_ids', 'allow_round_up'];

export function registerFreeGoods(app: FastifyInstance, { ctx, need }: Guards) {
  app.get('/free-goods-rules', { preHandler: need('view', 'sales') }, async (req) =>
    withContext(ctx(req), async (db) => ({
      rules: (await db.query(`${LIST} ORDER BY r.active DESC, r.priority, r.created_at`)).rows,
      ranges: (await db.query<{ r: string }>('SELECT DISTINCT range_name AS r FROM products WHERE range_name IS NOT NULL ORDER BY 1')).rows.map((x) => x.r),
    })));

  async function save(db: pg.PoolClient, b: z.infer<typeof ruleInput>, id?: string) {
    const values = [b.name, b.description ?? null, b.active, b.buyQty, b.freeQty, b.counting, b.reward,
      b.reward === 'product' ? (await productIds(db, [b.rewardProduct!]))[0] : null,
      b.repeat, b.maxFree ?? null, b.minOrderAmount ?? null,
      await ids(db, 'channels', b.channels, 'Canal'), await ids(db, 'parties', b.customers, 'Client'),
      b.countries, await productIds(db, b.products), b.ranges, b.kinds,
      b.stackWithRules, b.stackWithDiscount, b.priority, b.validFrom ?? null, b.validTo ?? null,
      await productIds(db, b.excludeProducts), b.allowRoundUp];
    if (id) {
      const set = COLS.map((c, i) => `${c} = $${i + 2}`).join(', ');
      const r = await db.query(`UPDATE free_goods_rules SET ${set}, updated_at = now(), updated_by = app_user() WHERE id = $1 RETURNING id`, [id, ...values]);
      if (!r.rowCount) throw new HttpError(404, 'Règle inconnue');
    } else {
      const params = values.map((_, i) => `$${i + 1}`).join(', ');
      id = (await db.query<{ id: string }>(
        `INSERT INTO free_goods_rules (brand_id, ${COLS.join(', ')}, updated_by) VALUES (app_brand(), ${params}, app_user()) RETURNING id`,
        values)).rows[0]!.id;
    }
    await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action, data) VALUES (app_brand(), app_user(), 'free_goods_rule', $1, 'save', $2)`,
      [id, JSON.stringify(b)]);
    return (await db.query(`${LIST} WHERE r.id = $1`, [id])).rows[0];
  }

  app.post('/free-goods-rules', { preHandler: need('edit', 'sale_prices') }, async (req, reply) => {
    const b = ruleInput.parse(req.body);
    return reply.code(201).send(await withContext(ctx(req), (db) => save(db, b)));
  });

  app.put('/free-goods-rules/:id', { preHandler: need('edit', 'sale_prices') }, async (req) => {
    const b = ruleInput.parse(req.body);
    const id = z.string().uuid().parse((req.params as { id: string }).id);
    return withContext(ctx(req), (db) => save(db, b, id));
  });
}
