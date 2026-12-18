import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';

// Achats de bout en bout, données fictives : pots commandés au palier de prix, livrés chez le façonnier en deux fois,
// une partie refusée (non conforme), reliquat soldé ; huile reçue par lot, coût moyen pondéré sur deux achats.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let other = '';
let commercial = '';
let appro = '';

async function call(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  const res = await call(method, path, payload, t);
  expect(res.statusCode, `${method} ${path} : ${res.body}`).toBeLessThan(300);
  return res.statusCode === 204 || !res.body ? null : res.json();
}
const login = async (email: string) => (await app.inject({ method: 'POST', url: '/login', payload: { email, password: 'motdepasse-solide' } })).json().token;
const stockAt = async (sku: string, location: string) => (await ok('GET', `/stock?sku=${sku}&location=${location}`))
  .reduce((s: number, r: { qty: string }) => s + Number(r.qty), 0);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  for (const slug of ['achats', 'voisine']) {
    const res = await app.inject({ method: 'POST', url: '/signup', payload: {
      brandName: slug, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' } });
    if (slug === 'achats') dir = res.json().token; else other = res.json().token;
  }
  await ok('PUT', '/settings/members', { email: 'com@achats.test', name: 'Com', roles: ['commercial'], password: 'motdepasse-solide' });
  await ok('PUT', '/settings/members', { email: 'appro@achats.test', name: 'Appro', roles: ['appro'], password: 'motdepasse-solide' });
  commercial = await login('com@achats.test');
  appro = await login('appro@achats.test');

  await ok('POST', '/parties', { code: 'VERRE', name: 'Verrerie du Nord', roles: ['vendor'], country: 'FR' });
  await ok('POST', '/parties', { code: 'ARGAN', name: 'Coopérative Argan', roles: ['vendor'], country: 'MA' });
  await ok('POST', '/parties', { code: 'PCA', name: 'PCA Conditionnement', roles: ['subcontractor'], country: 'FR' });
  await ok('POST', '/locations', { code: 'FAC-PCA', name: 'Chez PCA', kind: 'subcontractor', partyCode: 'PCA' });
  await ok('POST', '/products', { sku: 'AC-POT50', name: 'Pot verre 50 ml', kind: 'packaging' });
  await ok('POST', '/products', { sku: 'MP-ARGAN', name: 'Huile d’argan vierge (kg)', kind: 'raw_material' });
  await ok('POST', '/products/AC-POT50/suppliers', { vendorCode: 'VERRE', vendorRef: 'V-50', unitPrice: 0.3, moq: 5000,
    breaks: [{ minQty: 10000, unitPrice: 0.25 }] });
  await ok('POST', '/products/MP-ARGAN/suppliers', { vendorCode: 'ARGAN', vendorRef: 'ARG-1', unitPrice: 20 });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('achats et réceptions', () => {
  it('le catalogue d’un fournisseur montre ses références, paliers et minimums', async () => {
    const cat = await ok('GET', '/purchasing/catalogue?vendor=VERRE', undefined, appro);
    expect(cat).toEqual([expect.objectContaining({ sku: 'AC-POT50', vendor_ref: 'V-50', moq: '5000.00', breaks: [{ min_qty: 10000, unit_price: 0.25 }] })]);
  });

  it('crée une commande au prix du palier atteint, livrée chez le façonnier', async () => {
    const o = await ok('POST', '/purchase-orders', { vendor: 'VERRE', location: 'FAC-PCA', expectedOn: '2027-01-15',
      lines: [{ sku: 'AC-POT50', qty: 12000 }] }, appro);
    expect(o).toMatchObject({ number: 'CF-000001', status: 'draft', location: 'FAC-PCA', location_kind: 'subcontractor', total: 3000 });
    expect(o.lines[0]).toMatchObject({ sku: 'AC-POT50', vendor_ref: 'V-50', unit_price: '0.25000', qty: '12000.0000' });
  });

  it('refuse un article sans tarif chez ce fournisseur, sauf prix saisi', async () => {
    const res = await call('POST', '/purchase-orders', { vendor: 'VERRE', lines: [{ sku: 'MP-ARGAN', qty: 5 }] }, appro);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('indiquez le prix');
  });

  it('ne reçoit pas une commande pas encore envoyée ; une fois envoyée, elle ne se modifie plus', async () => {
    expect((await call('POST', '/purchase-orders/CF-000001/receipts', { lines: [{ sku: 'AC-POT50', qty: 1 }] }, appro)).statusCode).toBe(409);
    const o = await ok('POST', '/purchase-orders/CF-000001/send', { vendorRef: 'AR-7781' }, appro);
    expect(o).toMatchObject({ status: 'sent', vendor_ref: 'AR-7781' });
    expect((await call('PUT', '/purchase-orders/CF-000001', { vendor: 'VERRE', lines: [{ sku: 'AC-POT50', qty: 1 }] }, appro)).statusCode).toBe(409);
  });

  it('première réception partielle : entre en stock chez le façonnier, coût moyen posé', async () => {
    const r = await ok('POST', '/purchase-orders/CF-000001/receipts', { deliveryNote: 'BL-VN-100', lines: [{ sku: 'AC-POT50', qty: 7000 }] }, appro);
    expect(r.receipt).toBe('RC-000001');
    expect(r.order).toMatchObject({ status: 'partial' });
    expect(r.order.lines[0]).toMatchObject({ qty_received: '7000.0000', qty_open: '5000.0000' });
    expect(await stockAt('AC-POT50', 'FAC-PCA')).toBe(7000);
    expect((await ok('GET', '/products/AC-POT50')).avg_cost).toBe('0.25000');
  });

  it('refuse la sur-livraison sans accord explicite ; le refusé exige un motif et n’entre pas en stock', async () => {
    const over = await call('POST', '/purchase-orders/CF-000001/receipts', { lines: [{ sku: 'AC-POT50', qty: 6000 }] }, appro);
    expect(over.statusCode).toBe(409);
    expect((await call('POST', '/purchase-orders/CF-000001/receipts', { lines: [{ sku: 'AC-POT50', qty: 100, refused: 10 }] }, appro)).statusCode).toBe(400);
    const r = await ok('POST', '/purchase-orders/CF-000001/receipts', { lines: [{ sku: 'AC-POT50', qty: 4000, refused: 500, refusedReason: 'Pots rayés' }] }, appro);
    expect(r.order.status).toBe('partial');
    expect(r.order.receipts[1].lines[0]).toMatchObject({ qty: 4000, qty_refused: 500, refused_reason: 'Pots rayés' });
    expect(await stockAt('AC-POT50', 'FAC-PCA')).toBe(11000);
  });

  it('solde le reliquat avec un motif', async () => {
    expect((await call('POST', '/purchase-orders/CF-000001/close', {}, appro)).statusCode).toBe(400);
    const o = await ok('POST', '/purchase-orders/CF-000001/close', { reason: 'Fournisseur en rupture, reliquat abandonné' }, appro);
    expect(o).toMatchObject({ status: 'closed', closed_reason: 'Fournisseur en rupture, reliquat abandonné' });
    expect(o.lines[0]).toMatchObject({ qty_cancelled: '1000.0000', qty_open: '0.0000' });
  });

  it('matière suivie par lot : n° de lot obligatoire, DLUO enregistrée, coût moyen pondéré sur deux achats', async () => {
    await ok('POST', '/purchase-orders', { vendor: 'ARGAN', lines: [{ sku: 'MP-ARGAN', qty: 50 }] }, appro);
    await ok('POST', '/purchase-orders/CF-000002/send', {}, appro);
    expect((await call('POST', '/purchase-orders/CF-000002/receipts', { lines: [{ sku: 'MP-ARGAN', qty: 50 }] }, appro)).statusCode).toBe(400);
    const r = await ok('POST', '/purchase-orders/CF-000002/receipts', { lines: [{ sku: 'MP-ARGAN', qty: 50, lot: 'ARG-2612', expiresOn: '2028-06-30' }] }, appro);
    expect(r.order.status).toBe('received');
    expect(r.order.receipts[0].lines[0]).toMatchObject({ lot: 'ARG-2612', expires_on: expect.stringContaining('2028-06') });
    await ok('POST', '/purchase-orders', { vendor: 'ARGAN', lines: [{ sku: 'MP-ARGAN', qty: 50, unitPrice: 26 }] }, appro);
    await ok('POST', '/purchase-orders/CF-000003/send', {}, appro);
    await ok('POST', '/purchase-orders/CF-000003/receipts', { lines: [{ sku: 'MP-ARGAN', qty: 50, lot: 'ARG-2701' }] }, appro);
    expect((await ok('GET', '/products/MP-ARGAN')).avg_cost).toBe('23.00000');
    expect(await stockAt('MP-ARGAN', 'DEPOT')).toBe(100);
  });

  it('accepte une sur-livraison quand on le demande', async () => {
    await ok('POST', '/purchase-orders', { vendor: 'ARGAN', lines: [{ sku: 'MP-ARGAN', qty: 10 }] }, appro);
    await ok('POST', '/purchase-orders/CF-000004/send', {}, appro);
    const r = await ok('POST', '/purchase-orders/CF-000004/receipts', { acceptOver: true, lines: [{ sku: 'MP-ARGAN', qty: 10.4, lot: 'ARG-2702' }] }, appro);
    expect(r.order).toMatchObject({ status: 'received' });
    expect(r.order.lines[0].qty_received).toBe('10.4000');
  });

  it('une commande jamais reçue est annulée quand on la solde', async () => {
    await ok('POST', '/purchase-orders', { vendor: 'VERRE', lines: [{ sku: 'AC-POT50', qty: 5000 }] }, appro);
    const o = await ok('POST', '/purchase-orders/CF-000005/close', { reason: 'Doublon' }, appro);
    expect(o.status).toBe('cancelled');
  });

  it('les droits et l’isolation tiennent', async () => {
    expect((await call('GET', '/purchase-orders', undefined, commercial)).statusCode).toBe(403);
    expect((await call('POST', '/purchase-orders', { vendor: 'VERRE', lines: [{ sku: 'AC-POT50', qty: 1 }] }, commercial)).statusCode).toBe(403);
    expect(await ok('GET', '/purchase-orders', undefined, other)).toEqual([]);
    expect((await call('GET', '/purchase-orders/CF-000001', undefined, other)).statusCode).toBe(404);
    const list = await ok('GET', '/purchase-orders?status=closed,received', undefined, appro);
    expect(list.map((o: { number: string }) => o.number).sort()).toEqual(['CF-000001', 'CF-000002', 'CF-000003', 'CF-000004']);
  });
});
