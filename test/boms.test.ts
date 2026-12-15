import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';

// Nomenclature saisie à la main : composants créés sur place, prix fournisseur issu d'un devis avec paliers,
// chiffrage pour une série avant enregistrement.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let stock = '';
let commercial = '';

async function call(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  const res = await call(method, path, payload, t);
  expect(res.statusCode, `${method} ${path} : ${res.body}`).toBeLessThan(300);
  return res.statusCode === 204 ? null : res.json();
}
async function member(email: string, role: string) {
  await ok('PUT', '/settings/members', { email, name: role, roles: [role], password: 'motdepasse-solide' });
  return (await app.inject({ method: 'POST', url: '/login', payload: { email, password: 'motdepasse-solide' } })).json().token as string;
}

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  dir = (await app.inject({ method: 'POST', url: '/signup', payload: {
    brandName: 'Zéro', slug: 'zero', name: 'Dir', email: 'dir@zero.test', password: 'motdepasse-solide' } })).json().token;
  stock = await member('stock@zero.test', 'stock');
  commercial = await member('com@zero.test', 'commercial');

  await ok('POST', '/parties', { code: 'VERRE', name: 'Verrerie', roles: ['vendor'] });
  await ok('POST', '/parties', { code: 'FAC', name: 'Façonnier', roles: ['subcontractor'] });
  await ok('POST', '/products', { sku: 'CREME50', name: 'Crème 50 ml', kind: 'finished' });
  await ok('POST', '/products', { sku: 'POT50', name: 'Pot verre 50 ml', kind: 'component' });
  await ok('POST', '/products', { sku: 'VRAC-CR', name: 'Vrac crème', kind: 'bulk' });
  await ok('POST', '/products/POT50/suppliers', {
    vendorCode: 'VERRE', unitPrice: 0.42, moq: 2000, source: 'quote', sourceRef: 'DV-118', quotedOn: '2026-11-02', validUntil: '2027-05-02',
    breaks: [{ minQty: 5000, unitPrice: 0.36 }, { minQty: 20000, unitPrice: 0.31 }] });
  await ok('POST', '/products/VRAC-CR/suppliers', {
    vendorCode: 'VERRE', vendorRef: 'old', unitPrice: 12, source: 'quote', sourceRef: 'DV-090', validUntil: '2026-01-31' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

const draft = (batchQty: number) => ({
  processingCost: 0.5, outputQty: 1, batchQty,
  lines: [{ componentSku: 'POT50', qty: 1 }, { componentSku: 'VRAC-CR', qty: 0.05, scrapPct: 4 }, { componentSku: 'INCONNU', qty: 1 }],
});

describe('nomenclature manuelle', () => {
  it('chiffre une série au palier atteint et signale le devis expiré et la référence inconnue', async () => {
    const small = await ok('POST', '/boms/preview', draft(1000));
    expect(small.lines[0]).toMatchObject({ sku: 'POT50', unit_price: 0.42, source: 'quote', source_ref: 'DV-118', below_moq: true, expired: false });
    expect(small.lines[1]).toMatchObject({ sku: 'VRAC-CR', unit_price: 12, expired: true, amount: 0.624 });
    expect(small.lines[2]).toEqual({ sku: 'INCONNU', found: false });
    expect(small).toMatchObject({ expired_prices: 1, components_cost: 1.044, unit_cost: 1.544, batch_cost: 1544 });

    const big = await ok('POST', '/boms/preview', draft(20000));
    expect(big.lines[0]).toMatchObject({ unit_price: 0.31, below_moq: false });
    expect(big.unit_cost).toBe(1.434);
  });

  it('enregistre, puis la liste et la fiche donnent le coût au prix de base', async () => {
    const b = await ok('POST', '/boms', { productSku: 'CREME50', subcontractorCode: 'FAC', processingCost: 0.5,
      lines: [{ componentSku: 'POT50', qty: 1 }, { componentSku: 'VRAC-CR', qty: 0.05, scrapPct: 4 }] });
    const list = await ok('GET', '/boms');
    expect(list).toHaveLength(1);
    // liste chiffrée pour la série par défaut de la marque (5 000) : le pot passe au palier à 0,36
    expect(list[0]).toMatchObject({ sku: 'CREME50', subcontractor: 'FAC', line_count: 2, unit_cost: 1.484 });
    const one = await ok('GET', `/boms/${b.id}`);
    expect(one.lines.map((l: { sku: string }) => l.sku)).toEqual(['POT50', 'VRAC-CR']);
    const sheet = await ok('GET', '/products/POT50');
    expect(sheet.suppliers[0]).toMatchObject({ source: 'quote', source_ref: 'DV-118', breaks: [{ minQty: 5000 }, { minQty: 20000 }] });
  });

  it('montre les prix sans le coût de revient au rôle stock, et refuse le commercial', async () => {
    const s = await ok('POST', '/boms/preview', draft(1000), stock);
    expect(s.lines[0].unit_price).toBe(0.42);
    expect(s.unit_cost).toBeUndefined();
    expect((await call('POST', '/boms/preview', draft(1000), commercial)).statusCode).toBe(403);
    expect((await call('GET', '/boms', undefined, commercial)).statusCode).toBe(403);
  });

  it('donne un code automatique par type, réglable par la marque', async () => {
    expect((await ok('GET', '/products/next-code?kind=finished')).sku).toBe('PF-00001');
    const a = await ok('POST', '/products', { name: 'Gommage 200 ml', kind: 'finished' });
    expect(a).toMatchObject({ sku: 'PF-00001', unit: 'u' });
    const mp = await ok('POST', '/products', { name: 'Beurre de karité', kind: 'raw_material' });
    expect(mp).toMatchObject({ sku: 'MP-00001', unit: 'kg' });
    await ok('PUT', '/settings/brand', { codification: { separator: '', rules: { finished: { prefix: 'LSF', digits: 4 } } } });
    expect((await ok('POST', '/products', { name: 'Huile 50 ml', kind: 'finished' })).sku).toBe('LSF0001');
    expect((await call('PUT', '/settings/brand', { costing: { reference: 'cheapest' } }, stock)).statusCode).toBe(403);
    expect((await ok('GET', '/settings/brand', undefined, stock)).costing).toBeUndefined();
  });

  it('cherche par code, mot de la désignation et type', async () => {
    const r = await ok('GET', '/products/search?q=pot');
    expect(r[0].sku).toBe('POT50');
    expect((await ok('GET', '/products/search?q=creme 50')).map((x: { sku: string }) => x.sku)).toEqual(['CREME50']);
    expect((await ok('GET', '/products/search?q=&kinds=raw_material')).map((x: { sku: string }) => x.sku)).toEqual(['MP-00001']);
  });

  it('coffret : additionne le coût de revient des produits finis qu’il contient et refuse les boucles', async () => {
    await ok('POST', '/products', { sku: 'COFFRET1', name: 'Coffret découverte', kind: 'kit' });
    await ok('POST', '/products', { sku: 'ETUI-CF', name: 'Étui coffret', kind: 'packaging' });
    await ok('POST', '/products/ETUI-CF/suppliers', { vendorCode: 'VERRE', unitPrice: 1.2 });
    // 2 crèmes (1,484 chacune à 2 × 5 000) + 1 étui + 0,30 de mise en coffret
    const p = await ok('POST', '/boms/preview', { productSku: 'COFFRET1', processingCost: 0.3, batchQty: 5000,
      lines: [{ componentSku: 'CREME50', qty: 2 }, { componentSku: 'ETUI-CF', qty: 1 }] });
    expect(p.lines[0]).toMatchObject({ sku: 'CREME50', source: 'bom', vendor: 'FAC', unit_price: 1.484 });
    expect(p.unit_cost).toBeCloseTo(2 * 1.484 + 1.2 + 0.3, 4);
    await ok('POST', '/boms', { productSku: 'COFFRET1', processingCost: 0.3,
      lines: [{ componentSku: 'CREME50', qty: 2 }, { componentSku: 'ETUI-CF', qty: 1 }] });
    const loop = await call('POST', '/boms', { productSku: 'CREME50', subcontractorCode: 'FAC', lines: [{ componentSku: 'COFFRET1', qty: 1 }] });
    expect(loop.statusCode).toBe(400);
    expect(loop.json().error).toContain('COFFRET1');
    expect((await ok('POST', '/boms/preview', { productSku: 'CREME50', lines: [{ componentSku: 'COFFRET1', qty: 1 }] })).cycle).toBe('COFFRET1');
    const sheet = await ok('GET', '/products/COFFRET1');
    expect(sheet.ref_cost).toBeCloseTo(4.468, 4);
  });

  it('propose un prix par canal selon le coefficient et l’arrondi de la marque', async () => {
    await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'COFFRET1', unitPrice: 15 });
    await ok('PUT', '/settings/brand', { pricing: { channels: { FRANCE: { method: 'coef', coef: 3.5, rounding: 'end90' } } } });
    const sheet = await ok('GET', '/products/COFFRET1');
    // 4,468 × 3,5 = 15,638 → 15,90
    expect(sheet.prices.find((x: { channel: string }) => x.channel === 'FRANCE').suggested).toBe(15.9);
  });
});
