import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';

// Circuit de vente complet sur une petite marque : devis, commande, réservation par lot (le plus ancien d'abord),
// envoi partiel avec reliquat, facture, avoir avec retour en stock, encaissement.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let other = '';
let commercial = '';

async function call(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  const res = await call(method, path, payload, t);
  expect(res.statusCode, `${method} ${path} : ${res.body}`).toBeLessThan(300);
  return res.statusCode === 204 ? null : res.json();
}

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  for (const slug of ['vente', 'autre']) {
    const res = await app.inject({ method: 'POST', url: '/signup', payload: {
      brandName: slug, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' } });
    if (slug === 'vente') dir = res.json().token; else other = res.json().token;
  }
  await ok('PUT', '/settings/members', { email: 'com@vente.test', name: 'Com', roles: ['commercial'], password: 'motdepasse-solide' });
  commercial = (await app.inject({ method: 'POST', url: '/login', payload: { email: 'com@vente.test', password: 'motdepasse-solide' } })).json().token;

  await ok('POST', '/parties', { code: 'SPA1', name: 'Spa Lumière', roles: ['customer'], country: 'FR' });
  await ok('POST', '/parties', { code: 'DUBAI', name: 'Distributeur Dubaï', roles: ['distributor'], country: 'AE' });
  await ok('POST', '/products', { sku: 'SN100', name: 'Savon noir 100 ml', kind: 'finished' });
  await ok('POST', '/products', { sku: 'HA30', name: 'Huile argan 30 ml', kind: 'finished' });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'SN100', unitPrice: 13 });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'HA30', unitPrice: 9.5 });
  await ok('PUT', '/channel-prices', { channelCode: 'EXPORT', productSku: 'SN100', unitPrice: 7.8 });
  // Deux lots de savon : L-B est plus ancien (péremption plus proche), il doit partir en premier.
  await ok('POST', '/stock/adjustments', { sku: 'SN100', locationCode: 'DEPOT', qty: 30, lotCode: 'L-A', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'SN100', locationCode: 'DEPOT', qty: 20, lotCode: 'L-B', reason: 'stock de départ' });
  const brandId = (await ok('GET', '/me')).brand.id;
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  await db.query('BEGIN');
  await db.query(`SELECT set_config('app.brand_id', $1, true)`, [brandId]);
  await db.query(`UPDATE lots SET expires_on = CASE code WHEN 'L-B' THEN DATE '2027-06-30' ELSE DATE '2028-01-31' END`);
  await db.query('COMMIT');
  await db.end();
  await ok('POST', '/stock/adjustments', { sku: 'HA30', locationCode: 'DEPOT', qty: 5, reason: 'stock de départ' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('circuit de vente', () => {
  it('crée un devis au prix du canal, avec gratuité et TVA française', async () => {
    const o = await ok('POST', '/orders', { customer: 'SPA1', lines: [
      { sku: 'SN100', qty: 36 }, { sku: 'SN100', qty: 6, free: true }, { sku: 'HA30', qty: 10, discountPercent: 10 }] });
    expect(o).toMatchObject({ number: 'CD-000001', status: 'draft', channel: 'FRANCE', location: 'DEPOT' });
    expect(o.lines.map((l: { amount_net: number }) => l.amount_net)).toEqual([468, 0, 85.5]);
    expect(o).toMatchObject({ total_net: 553.5, total_tax: 110.7, total_gross: 664.2 });
  });

  it("refuse de changer le prix sans le droit sur les prix de vente", async () => {
    const res = await call('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 1, unitPrice: 1 }] }, commercial);
    expect(res.statusCode).toBe(403);
  });

  it('confirme : réserve le lot le plus ancien d’abord et met le manque en reliquat', async () => {
    const o = await ok('POST', '/orders/CD-000001/confirm');
    expect(o.status).toBe('confirmed');
    const [sn, free, ha] = o.lines;
    expect(Number(sn.qty_reserved) + Number(free.qty_reserved)).toBe(42);
    expect(Number(ha.qty_reserved)).toBe(5);
    expect(ha.qty_backorder).toBe(5);
    expect(Number(sn.available)).toBe(8);                  // 50 en stock − 42 réservés
    // Une autre commande ne peut plus prendre que les 8 restants.
    const o2 = await ok('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 10 }] });
    const c2 = await ok('POST', `/orders/${o2.number}/confirm`);
    expect(Number(c2.lines[0].qty_reserved)).toBe(8);
    expect(c2.lines[0].qty_backorder).toBe(2);
    await ok('POST', `/orders/${o2.number}/cancel`);
  });

  it('expédie partiellement : sortie de stock par lot, commande en cours', async () => {
    const o = await ok('POST', '/orders/CD-000001/ship', { lines: [{ sku: 'SN100', qty: 30 }, { sku: 'HA30', qty: 5 }] });
    expect(o.status).toBe('in_progress');
    expect(o.shipments).toHaveLength(1);
    const lots = o.shipments[0].lines.filter((l: { sku: string }) => l.sku === 'SN100').map(({ sku, lot, qty }: { sku: string; lot: string; qty: number }) => ({ sku, lot, qty: Number(qty) }));
    expect(lots).toEqual([{ sku: 'SN100', lot: 'L-B', qty: 20 }, { sku: 'SN100', lot: 'L-A', qty: 10 }]);
    const stock = await ok('GET', '/stock?sku=SN100');
    expect(stock.map((s: { lot: string; qty: string }) => [s.lot, Number(s.qty)])).toEqual([['L-A', 20]]);
  });

  it('facture ce qui est parti, une seule fois', async () => {
    const inv = await ok('POST', '/orders/CD-000001/invoice');
    expect(inv).toMatchObject({ number: 'FA-000001', status: 'open', customer: 'SPA1' });
    // 30 savons à 13 € (dont 6 gratuits restent réservés : les 30 premiers sont payants) + 5 huiles à 9,50 − 10 %
    expect(Number(inv.total_net)).toBe(390 + 42.75);
    expect(Number(inv.total_gross)).toBe(519.3);
    expect((await call('POST', '/orders/CD-000001/invoice')).statusCode).toBe(409);
  });

  it('termine la commande, facture le solde, puis avoir avec retour en stock et encaissement', async () => {
    const o = await ok('POST', '/orders/CD-000001/ship');
    expect(o.status).toBe('in_progress');              // il manque encore 5 huiles
    const closed = await ok('POST', '/orders/CD-000001/cancel');
    expect(closed.status).toBe('closed');
    const inv2 = await ok('POST', '/orders/CD-000001/invoice');
    expect(Number(inv2.total_net)).toBe(78);           // 6 savons payants + 6 gratuits à 0

    const av = await ok('POST', '/invoices/FA-000001/credit-notes', { reason: 'Pots cassés', lines: [{ sku: 'SN100', qty: 2 }], restockLocation: 'DEPOT' });
    expect(av.credit_note).toBe('AV-000001');
    expect(Number(av.invoice.credited)).toBe(31.2);    // 2 × 13 € + TVA
    const paid = await ok('POST', '/invoices/FA-000001/payments', { amount: 488.1, method: 'virement' });
    expect(paid.status).toBe('paid');
    expect((await call('POST', '/invoices/FA-000001/payments', { amount: 1 })).statusCode).toBe(400);
    const open = await ok('GET', '/invoices?open=true');
    expect(open.map((i: { number: string }) => i.number)).toEqual(['FA-000002']);
  });

  it('export : canal du client, TVA à 0 %', async () => {
    const o = await ok('POST', '/orders', { customer: 'DUBAI', channel: 'EXPORT', lines: [{ sku: 'SN100', qty: 10 }] });
    expect(o).toMatchObject({ total_net: 78, total_tax: 0 });
  });

  it("une autre marque ne voit rien", async () => {
    expect((await call('GET', '/orders/CD-000001', undefined, other)).statusCode).toBe(404);
    expect(await ok('GET', '/orders', undefined, other)).toEqual([]);
  });

  it('le commercial voit les ventes mais pas la facturation', async () => {
    expect((await call('GET', '/orders', undefined, commercial)).statusCode).toBe(200);
    expect((await call('POST', '/orders/CD-000001/invoice', undefined, commercial)).statusCode).toBe(403);
  });
});
