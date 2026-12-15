import type pg from 'pg';

// Moteur des gratuités. Pur : il reçoit les lignes payantes d'une commande et les règles de la marque,
// et rend les lignes offertes à ajouter, plus des conseils (« encore 2 pour 1 offert »).

export interface FreeRule {
  id: string;
  name: string;
  buy_qty: number;
  free_qty: number;
  counting: 'per_article' | 'combined';
  reward: 'same' | 'cheapest' | 'product';
  reward_product_id: string | null;
  repeat: boolean;
  max_free: number | null;
  min_order_amount: number | null;
  channel_ids: string[];
  party_ids: string[];
  countries: string[];
  product_ids: string[];
  ranges: string[];
  kinds: string[];
  exclude_product_ids: string[];
  allow_round_up: boolean;
  stack_with_rules: boolean;
  stack_with_discount: boolean;
  priority: number;
  valid_from: string | null;
  valid_to: string | null;
}

export interface PaidLine {
  productId: string;
  sku: string;
  name: string;
  kind: string;
  range: string | null;
  qty: number;
  unitPrice: number;
  discountPercent: number;
}

export interface OrderContext { channelId: string | null; partyId: string; country: string | null; date: string }
export interface FreeLine { productId: string; qty: number; ruleId: string }
export interface Hint { ruleId: string; rule: string; message: string; canRoundUp?: boolean }

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
const fmtQty = (n: number) => String(Math.round(n * 1000) / 1000).replace('.', ',');

export function ruleApplies(r: FreeRule, o: OrderContext) {
  if (r.valid_from && o.date < r.valid_from) return false;
  if (r.valid_to && o.date > r.valid_to) return false;
  if (r.channel_ids.length && (!o.channelId || !r.channel_ids.includes(o.channelId))) return false;
  if (r.party_ids.length && !r.party_ids.includes(o.partyId)) return false;
  if (r.countries.length && !r.countries.includes(o.country ?? 'FR')) return false;
  return true;
}

export function inScope(r: FreeRule, l: PaidLine) {
  if (r.exclude_product_ids.includes(l.productId)) return false;
  if (r.product_ids.length && !r.product_ids.includes(l.productId)) return false;
  if (r.ranges.length && !(l.range && r.ranges.some((x) => x.toLowerCase() === l.range!.toLowerCase()))) return false;
  if (r.kinds.length && !r.kinds.includes(l.kind)) return false;
  return true;
}

// Nombre de tranches atteintes pour une quantité. Arrondi : la tranche entamée compte (5 achetés sur 6 → 1 offert).
const tiers = (r: FreeRule, q: number, up: boolean) => {
  if (up && q > 0) return r.repeat ? Math.ceil(q / r.buy_qty) : 1;
  return q < r.buy_qty ? 0 : r.repeat ? Math.floor(q / r.buy_qty) : 1;
};

export function computeFreeGoods(rules: FreeRule[], lines: PaidLine[], o: OrderContext, off: string[] = [], roundUp: string[] = []) {
  const free: FreeLine[] = [];
  const hints: Hint[] = [];
  const orderNet = lines.reduce((s, l) => s + l.qty * l.unitPrice * (1 - l.discountPercent / 100), 0);
  // Article → règles qui l'ont déjà récompensé (pour le cumul).
  const claimed = new Map<string, FreeRule[]>();
  const sorted = [...rules].sort((a, b) => a.priority - b.priority);

  for (const r of sorted) {
    if (off.includes(r.id) || !ruleApplies(r, o)) continue;
    const eligible = lines.filter((l) => inScope(r, l)
      && (r.stack_with_discount || l.discountPercent === 0)
      && !(claimed.get(l.productId) ?? []).some((c) => !r.stack_with_rules || !c.stack_with_rules));
    if (!eligible.length) continue;
    if (r.min_order_amount && orderNet < r.min_order_amount) {
      const missing = Math.round((r.min_order_amount - orderNet) * 100) / 100;
      hints.push({ ruleId: r.id, rule: r.name, message: `Encore ${missing.toFixed(2).replace('.', ',')} € HT de commande pour profiter de « ${r.name} »` });
      continue;
    }
    // Groupes comptés ensemble : un par article, ou un seul pour tout le périmètre.
    const groups = new Map<string, PaidLine[]>();
    for (const l of eligible) {
      const k = r.counting === 'combined' ? '*' : l.productId;
      groups.set(k, [...(groups.get(k) ?? []), l]);
    }
    let budget = r.max_free ?? Infinity;
    const given: FreeLine[] = [];
    for (const g of groups.values()) {
      const q = g.reduce((s, l) => s + l.qty, 0);
      const up = r.allow_round_up && roundUp.includes(r.id);
      const t = tiers(r, q, up);
      const label = r.counting === 'combined' ? 'du périmètre' : `de ${g[0]!.sku}`;
      if (!up && (t === 0 || r.repeat)) {
        const left = r.buy_qty - (q % r.buy_qty);
        if (left > 0 && left < r.buy_qty && left <= Math.max(1, Math.ceil(r.buy_qty / 2)))
          hints.push({ ruleId: r.id, rule: r.name, message: `Encore ${fmtQty(left)} ${label} pour ${plural(r.free_qty, 'offert')} de plus (« ${r.name} »)`,
            canRoundUp: r.allow_round_up });
      }
      let qtyFree = Math.min(t * r.free_qty, budget);
      if (qtyFree <= 0) continue;
      budget -= qtyFree;
      if (r.reward === 'product' && r.reward_product_id) given.push({ productId: r.reward_product_id, qty: qtyFree, ruleId: r.id });
      else if (r.counting === 'combined' && r.reward === 'cheapest') {
        // Les moins chers du panier sont offerts, sans dépasser ce qui a été commandé de chacun.
        const byPrice = [...g].sort((a, b) => a.unitPrice * (1 - a.discountPercent / 100) - b.unitPrice * (1 - b.discountPercent / 100));
        for (const l of byPrice) {
          if (qtyFree <= 0) break;
          const take = Math.min(qtyFree, l.qty);
          given.push({ productId: l.productId, qty: take, ruleId: r.id });
          qtyFree -= take;
        }
        if (qtyFree > 0) given.push({ productId: byPrice[0]!.productId, qty: qtyFree, ruleId: r.id });
      } else if (r.counting === 'combined') {
        // « Même article » sur un périmètre cumulé : on offre l'article le plus commandé.
        const top = [...g].sort((a, b) => b.qty - a.qty)[0]!;
        given.push({ productId: top.productId, qty: qtyFree, ruleId: r.id });
      } else given.push({ productId: g[0]!.productId, qty: qtyFree, ruleId: r.id });
      for (const l of g) claimed.set(l.productId, [...(claimed.get(l.productId) ?? []), r]);
    }
    // Regroupe les offerts d'un même article.
    for (const f of given) {
      const same = free.find((x) => x.productId === f.productId && x.ruleId === f.ruleId);
      if (same) same.qty += f.qty; else free.push({ ...f });
    }
  }
  return { free, hints };
}

const RULE_COLUMNS = `id, name, buy_qty, free_qty, counting, reward, reward_product_id, repeat, max_free, min_order_amount::float8 AS min_order_amount,
  channel_ids::text[] AS channel_ids, party_ids::text[] AS party_ids, countries, product_ids::text[] AS product_ids, ranges, kinds,
  exclude_product_ids::text[] AS exclude_product_ids, allow_round_up, stack_with_rules, stack_with_discount, priority, to_char(valid_from, 'YYYY-MM-DD') AS valid_from, to_char(valid_to, 'YYYY-MM-DD') AS valid_to`;

export async function loadActiveRules(db: pg.PoolClient) {
  return (await db.query<FreeRule>(`SELECT ${RULE_COLUMNS} FROM free_goods_rules WHERE active ORDER BY priority, created_at`)).rows;
}

// Recalcule les lignes offertes automatiquement d'une commande en brouillon.
// Les gratuités saisies à la main (sans règle) ne sont jamais touchées et ne comptent pas comme achetées.
export async function applyFreeGoods(db: pg.PoolClient, orderId: string) {
  const o = (await db.query<{ channel_id: string | null; party_id: string; country: string | null; date: string; off: string[]; up: string[] }>(
    `SELECT o.channel_id, o.party_id, p.country, to_char(o.ordered_on, 'YYYY-MM-DD') AS date, o.free_rules_off::text[] AS off,
            o.free_rules_round_up::text[] AS up
     FROM sales_orders o JOIN parties p ON p.id = o.party_id WHERE o.id = $1`, [orderId])).rows[0]!;
  await db.query('DELETE FROM sales_order_lines WHERE order_id = $1 AND free_rule_id IS NOT NULL', [orderId]);
  const lines = await paidLines(db, orderId);
  const { free, hints } = computeFreeGoods(await loadActiveRules(db), lines, { channelId: o.channel_id, partyId: o.party_id, country: o.country, date: o.date }, o.off, o.up);
  const vat = (await db.query<{ vat_rate: string }>('SELECT vat_rate FROM sales_order_lines WHERE order_id = $1 LIMIT 1', [orderId])).rows[0]?.vat_rate ?? 20;
  let seq = Number((await db.query<{ m: string }>('SELECT COALESCE(MAX(seq), 0) AS m FROM sales_order_lines WHERE order_id = $1', [orderId])).rows[0]!.m);
  for (const f of free) {
    // L'offert garde le prix du canal (valeur de la gratuité visible), remisé à 100 %.
    const price = (await db.query<{ unit_price: string }>(
      `SELECT unit_price FROM channel_prices WHERE product_id = $1 AND channel_id = $2 AND valid_from <= CURRENT_DATE
       ORDER BY valid_from DESC LIMIT 1`, [f.productId, o.channel_id])).rows[0]?.unit_price ?? 0;
    await db.query(
      `INSERT INTO sales_order_lines (brand_id, order_id, seq, product_id, qty, unit_price, discount_percent, is_free, free_rule_id, vat_rate)
       VALUES (app_brand(), $1, $2, $3, $4, $5, 100, true, $6, $7)`, [orderId, ++seq, f.productId, f.qty, price, f.ruleId, vat]);
  }
  return hints;
}

async function paidLines(db: pg.PoolClient, orderId: string): Promise<PaidLine[]> {
  return (await db.query(
    `SELECT l.product_id AS "productId", p.sku, p.name, p.kind::text AS kind, p.range_name AS range, l.qty::float8 AS qty,
            l.unit_price::float8 AS "unitPrice", l.discount_percent::float8 AS "discountPercent"
     FROM sales_order_lines l JOIN products p ON p.id = l.product_id WHERE l.order_id = $1 AND NOT l.is_free ORDER BY l.seq`, [orderId])).rows;
}

// Conseils et offres d'une commande, pour l'écran : sans rien écrire.
export async function freeGoodsInfo(db: pg.PoolClient, orderId: string) {
  const o = (await db.query<{ channel_id: string | null; party_id: string; country: string | null; date: string; off: string[]; up: string[]; status: string }>(
    `SELECT o.channel_id, o.party_id, p.country, to_char(o.ordered_on, 'YYYY-MM-DD') AS date, o.free_rules_off::text[] AS off,
            o.free_rules_round_up::text[] AS up, o.status::text AS status
     FROM sales_orders o JOIN parties p ON p.id = o.party_id WHERE o.id = $1`, [orderId])).rows[0]!;
  const rules = await loadActiveRules(db);
  const ctxO = { channelId: o.channel_id, partyId: o.party_id, country: o.country, date: o.date };
  const { hints } = o.status === 'draft' ? computeFreeGoods(rules, await paidLines(db, orderId), ctxO, o.off, o.up) : { hints: [] };
  const names = new Map(rules.map((r) => [r.id, r.name]));
  const off = o.off.map((id) => ({ id, name: names.get(id) ?? 'Offre supprimée' }));
  const roundedUp = o.up.map((id) => ({ id, name: names.get(id) ?? 'Offre supprimée' }));
  return { hints, off, rounded_up: roundedUp };
}
