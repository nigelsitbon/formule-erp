import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { computeFreeGoods, type FreeRule, type PaidLine } from '../src/free-goods.js';

// Gratuités paramétrables : 6+1 par article, cumul sur une gamme, article cadeau, périmètre, dates, seuil, cumul.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let commercial = '';

async function call(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  const res = await call(method, path, payload, t);
  expect(res.statusCode, `${method} ${path} : ${res.body}`).toBeLessThan(300);
  return res.statusCode === 204 ? null : res.json();
}
type Line = { sku: string; qty: string; is_free: boolean; free_rule: string | null; free_rule_id: string | null; amount_net: number; unit_price: string };
const freeOf = (o: { lines: Line[] }) => o.lines.filter((l) => l.free_rule).map((l) => [l.sku, Number(l.qty), l.free_rule]);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  dir = (await app.inject({ method: 'POST', url: '/signup', payload: {
    brandName: 'Offres', slug: 'offres', name: 'Dir', email: 'dir@offres.test', password: 'motdepasse-solide' } })).json().token;
  await ok('PUT', '/settings/members', { email: 'com@offres.test', name: 'Com', roles: ['commercial'], password: 'motdepasse-solide' });
  commercial = (await app.inject({ method: 'POST', url: '/login', payload: { email: 'com@offres.test', password: 'motdepasse-solide' } })).json().token;
  await ok('POST', '/parties', { code: 'SPA1', name: 'Spa Lumière', roles: ['customer'], country: 'FR' });
  await ok('POST', '/parties', { code: 'SPA2', name: 'Spa Soleil', roles: ['customer'], country: 'FR' });
  await ok('POST', '/parties', { code: 'DUBAI', name: 'Distributeur Dubaï', roles: ['distributor'], country: 'AE' });
  await ok('POST', '/products', { sku: 'SN100', name: 'Savon noir 100 ml', kind: 'finished', rangeName: 'Hammam' });
  await ok('POST', '/products', { sku: 'RH200', name: 'Rhassoul 200 g', kind: 'finished', rangeName: 'Hammam' });
  await ok('POST', '/products', { sku: 'HA30', name: 'Huile argan 30 ml', kind: 'finished', rangeName: 'Argan' });
  await ok('POST', '/products', { sku: 'TEST5', name: 'Testeur 5 ml', kind: 'finished' });
  for (const [sku, price] of [['SN100', 13], ['RH200', 11], ['HA30', 9.5], ['TEST5', 2]] as const) {
    await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: sku, unitPrice: price });
    await ok('PUT', '/channel-prices', { channelCode: 'EXPORT', productSku: sku, unitPrice: price / 2 });
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('règles de gratuité', () => {
  let sixPlusOne = '';

  it('crée une règle 6+1 limitée au canal France, et refuse sans le droit sur les prix', async () => {
    const res = await call('POST', '/free-goods-rules', { name: '6+1', buyQty: 6, freeQty: 1 }, commercial);
    expect(res.statusCode).toBe(403);
    const r = await ok('POST', '/free-goods-rules', { name: '6+1 France', buyQty: 6, freeQty: 1, channels: ['FRANCE'] });
    expect(r).toMatchObject({ name: '6+1 France', counting: 'per_article', reward: 'same', repeat: true, channels: ['FRANCE'] });
    sixPlusOne = r.id;
    const list = await ok('GET', '/free-goods-rules', undefined, commercial);
    expect(list.rules).toHaveLength(1);
    expect(list.ranges).toEqual(['Argan', 'Hammam']);
  });

  it('ajoute les offerts par article et par tranche, à 0 €, et conseille la tranche suivante', async () => {
    const o = await ok('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 13 }, { sku: 'HA30', qty: 4 }] });
    expect(freeOf(o)).toEqual([['SN100', 2, '6+1 France']]);
    const free = o.lines.find((l: Line) => l.free_rule)!;
    expect(free).toMatchObject({ is_free: true, amount_net: 0 });
    expect(Number(free.unit_price)).toBe(13);
    expect(o.total_net).toBe(13 * 13 + 4 * 9.5);
    expect(o.free_goods.hints.map((h: { message: string }) => h.message)).toEqual([
      'Encore 2 de HA30 pour 1 offert de plus (« 6+1 France »)']);
  });

  it("recalcule à la modification sans dupliquer, même si l'écran renvoie les lignes offertes", async () => {
    const o = await ok('PUT', '/orders/CD-000001', { customer: 'SPA1', lines: [
      { sku: 'SN100', qty: 13 }, { sku: 'HA30', qty: 6 }, { sku: 'SN100', qty: 2, free: true, rule: sixPlusOne }] });
    expect(freeOf(o)).toEqual([['SN100', 2, '6+1 France'], ['HA30', 1, '6+1 France']]);
  });

  it('le commercial peut retirer une offre d’un devis, puis la remettre', async () => {
    let o = await ok('POST', '/orders/CD-000001/free-goods', { rule: sixPlusOne, off: true }, commercial);
    expect(freeOf(o)).toEqual([]);
    expect(o.free_goods.off).toEqual([{ id: sixPlusOne, name: '6+1 France' }]);
    o = await ok('POST', '/orders/CD-000001/free-goods', { rule: sixPlusOne, off: false }, commercial);
    expect(freeOf(o)).toHaveLength(2);
  });

  it('arrondit au-dessus sur demande du commercial, et exclut les articles choisis', async () => {
    let o = await ok('POST', '/orders/CD-000001/free-goods/round-up', { rule: sixPlusOne, on: true }, commercial);
    expect(freeOf(o)).toEqual([['SN100', 3, '6+1 France'], ['HA30', 1, '6+1 France']]);
    expect(o.free_goods.rounded_up).toEqual([{ id: sixPlusOne, name: '6+1 France' }]);
    o = await ok('POST', '/orders/CD-000001/free-goods/round-up', { rule: sixPlusOne, on: false }, commercial);
    expect(freeOf(o)).toEqual([['SN100', 2, '6+1 France'], ['HA30', 1, '6+1 France']]);
    await ok('PUT', `/free-goods-rules/${sixPlusOne}`, { name: '6+1 France', buyQty: 6, freeQty: 1, channels: ['FRANCE'], excludeProducts: ['HA30'], allowRoundUp: false });
    o = await ok('PUT', '/orders/CD-000001', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 13 }, { sku: 'HA30', qty: 6 }] });
    expect(freeOf(o)).toEqual([['SN100', 2, '6+1 France']]);
    const res = await call('POST', '/orders/CD-000001/free-goods/round-up', { rule: sixPlusOne, on: true });
    expect(res.statusCode).toBe(403);
    await ok('PUT', `/free-goods-rules/${sixPlusOne}`, { name: '6+1 France', buyQty: 6, freeQty: 1, channels: ['FRANCE'] });
    o = await ok('PUT', '/orders/CD-000001', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 13 }, { sku: 'HA30', qty: 6 }] });
    expect(freeOf(o)).toHaveLength(2);
  });

  it('ne s’applique pas hors périmètre (canal export)', async () => {
    const o = await ok('POST', '/orders', { customer: 'DUBAI', channel: 'EXPORT', lines: [{ sku: 'SN100', qty: 12 }] });
    expect(freeOf(o)).toEqual([]);
  });

  it('les offerts suivent la commande confirmée jusqu’à la facture, à 0 €', async () => {
    await ok('POST', '/stock/adjustments', { sku: 'SN100', locationCode: 'DEPOT', qty: 100, reason: 'départ' });
    await ok('POST', '/stock/adjustments', { sku: 'HA30', locationCode: 'DEPOT', qty: 100, reason: 'départ' });
    await ok('POST', '/orders/CD-000001/confirm');
    const res = await call('POST', '/orders/CD-000001/free-goods', { rule: sixPlusOne, off: true });
    expect(res.statusCode).toBe(409);
    await ok('POST', '/orders/CD-000001/ship');
    const inv = await ok('POST', '/orders/CD-000001/invoice');
    expect(Number(inv.total_net)).toBe(13 * 13 + 6 * 9.5);
    expect(inv.lines).toHaveLength(4);
  });

  it('cumul sur une gamme : le moins cher est offert, avec seuil de commande et dates', async () => {
    await ok('PUT', `/free-goods-rules/${sixPlusOne}`, { name: '6+1 France', buyQty: 6, freeQty: 1, channels: ['FRANCE'], active: false });
    const r = await ok('POST', '/free-goods-rules', { name: 'Hammam 10+2', buyQty: 10, freeQty: 2, counting: 'combined', reward: 'cheapest',
      ranges: ['hammam'], minOrderAmount: 120, validFrom: '2020-01-01', validTo: '2099-12-31' });
    expect(r.ranges).toEqual(['hammam']);
    let o = await ok('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 6 }, { sku: 'RH200', qty: 4 }, { sku: 'HA30', qty: 1 }] });
    expect(freeOf(o)).toEqual([['RH200', 2, 'Hammam 10+2']]);
    o = await ok('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'RH200', qty: 10 }] });
    expect(freeOf(o)).toEqual([]);
    expect(o.free_goods.hints[0].message).toBe('Encore 10,00 € HT de commande pour profiter de « Hammam 10+2 »');
    await ok('PUT', `/free-goods-rules/${r.id}`, { name: 'Hammam 10+2', buyQty: 10, freeQty: 2, counting: 'combined', reward: 'cheapest',
      ranges: ['hammam'], validTo: '2021-01-01', active: true });
    o = await ok('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 20 }] });
    expect(freeOf(o)).toEqual([]);
    await ok('PUT', `/free-goods-rules/${r.id}`, { name: 'Hammam 10+2', buyQty: 10, freeQty: 2, active: false });
  });

  it('article cadeau pour un client donné, une seule fois, et sans remise', async () => {
    await ok('POST', '/free-goods-rules', { name: 'Testeur SPA2', buyQty: 12, freeQty: 3, counting: 'combined', reward: 'product',
      rewardProduct: 'TEST5', customers: ['SPA2'], repeat: false, stackWithDiscount: false });
    let o = await ok('POST', '/orders', { customer: 'SPA2', lines: [{ sku: 'SN100', qty: 30 }, { sku: 'HA30', qty: 6, discountPercent: 10 }] });
    expect(freeOf(o)).toEqual([['TEST5', 3, 'Testeur SPA2']]);
    o = await ok('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 30 }] });
    expect(freeOf(o)).toEqual([]);
    const bad = await call('POST', '/free-goods-rules', { name: 'x', buyQty: 1, freeQty: 1, reward: 'product' });
    expect(bad.statusCode).toBe(400);
  });
});

describe('moteur de gratuités', () => {
  const base: FreeRule = { id: 'a', name: 'A', buy_qty: 6, free_qty: 1, counting: 'per_article', reward: 'same', reward_product_id: null,
    repeat: true, max_free: null, min_order_amount: null, channel_ids: [], party_ids: [], countries: [], product_ids: [], ranges: [], kinds: [],
    stack_with_rules: false, stack_with_discount: true, priority: 100, valid_from: null, valid_to: null, exclude_product_ids: [], allow_round_up: true };
  const line = (productId: string, qty: number, unitPrice = 10): PaidLine => ({ productId, sku: productId, name: productId, kind: 'finished', range: null, qty, unitPrice, discountPercent: 0 });
  const o = { channelId: null, partyId: 'c', country: 'FR', date: '2026-12-15' };

  it('plafonne les offerts par commande', () => {
    expect(computeFreeGoods([{ ...base, max_free: 3 }], [line('p', 60)], o).free).toEqual([{ productId: 'p', qty: 3, ruleId: 'a' }]);
  });

  it('une règle non cumulable ne s’ajoute pas à une autre sur le même article ; deux cumulables s’ajoutent', () => {
    const b = { ...base, id: 'b', name: 'B', buy_qty: 12, free_qty: 2, priority: 200 };
    expect(computeFreeGoods([base, b], [line('p', 12)], o).free).toEqual([{ productId: 'p', qty: 2, ruleId: 'a' }]);
    const both = computeFreeGoods([{ ...base, stack_with_rules: true }, { ...b, stack_with_rules: true }], [line('p', 12)], o).free;
    expect(both).toEqual([{ productId: 'p', qty: 2, ruleId: 'a' }, { productId: 'p', qty: 2, ruleId: 'b' }]);
  });

  it('exclut des articles et arrondit la tranche entamée si demandé', () => {
    expect(computeFreeGoods([{ ...base, exclude_product_ids: ['p'] }], [line('p', 12), line('q', 6)], o).free).toEqual([{ productId: 'q', qty: 1, ruleId: 'a' }]);
    expect(computeFreeGoods([base], [line('p', 11)], o, [], ['a']).free).toEqual([{ productId: 'p', qty: 2, ruleId: 'a' }]);
    expect(computeFreeGoods([{ ...base, allow_round_up: false }], [line('p', 11)], o, [], ['a']).free).toEqual([{ productId: 'p', qty: 1, ruleId: 'a' }]);
  });

  it('filtre par pays et par type d’article', () => {
    expect(computeFreeGoods([{ ...base, countries: ['AE'] }], [line('p', 6)], o).free).toEqual([]);
    expect(computeFreeGoods([{ ...base, kinds: ['kit'] }], [line('p', 6)], o).free).toEqual([]);
  });
});
