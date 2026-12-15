import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool, withContext } from '../src/db/pool.js';

// Scénario d'une petite marque sans usine, sur le modèle de LSDS Lab (chiffres de test).
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let token = '';
let other = '';

async function call(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = token) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) {
  const res = await call(method, path, payload);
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
  for (const slug of ['lab', 'autre']) {
    const res = await app.inject({ method: 'POST', url: '/signup', payload: {
      brandName: slug, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' } });
    if (slug === 'lab') token = res.json().token; else other = res.json().token;
  }
  // Tiers : un verrier, un imprimeur, un façonnier
  await ok('POST', '/parties', { code: 'BRUNI', name: 'Verrier', roles: ['vendor'] });
  await ok('POST', '/parties', { code: 'PPP', name: 'Imprimeur', roles: ['vendor'] });
  await ok('POST', '/parties', { code: 'PCA', name: 'Façonnier', roles: ['subcontractor'] });
  // Composants et produit fini
  for (const [sku, name] of [['POT100', 'Pot verre 100 ml'], ['CAPOT100', 'Capot pot 100 ml'], ['ETIQ-SN', 'Étiquette savon noir']])
    await ok('POST', '/products', { sku, name, kind: 'component', lotTracked: false });
  await ok('POST', '/products', { sku: 'SN100', name: 'Savon noir 100 ml', kind: 'finished', volume: 100, volumeUnit: 'ml' });
  // Prix au mille convertis en prix unitaire
  await ok('POST', '/products/POT100/suppliers', { vendorCode: 'BRUNI', vendorRef: '26187D2', unitPrice: 0.149, packaging: 'croisillon sur palette' });
  await ok('POST', '/products/CAPOT100/suppliers', { vendorCode: 'BRUNI', vendorRef: '26042B3', unitPrice: 0.045 });
  await ok('POST', '/products/ETIQ-SN/suppliers', { vendorCode: 'PPP', unitPrice: 0.12 });
  await ok('POST', '/boms', { productSku: 'SN100', subcontractorCode: 'PCA', processingCost: 1.5, lines: [
    { componentSku: 'POT100', qty: 1 }, { componentSku: 'CAPOT100', qty: 1 }, { componentSku: 'ETIQ-SN', qty: 1, scrapPct: 10 }] });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'SN100', unitPrice: 13 });
  await ok('PUT', '/channel-prices', { channelCode: 'EXPORT', productSku: 'SN100', unitPrice: 15.6 });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('catalogue et coût de revient', () => {
  it('calcule le coût de revient : composants, pertes et façon', async () => {
    const p = await ok('GET', '/products/SN100');
    // 0,149 + 0,045 + 0,12 × 1,10 + 1,50 de façon = 1,826
    expect(Number(p.boms[0].unit_cost)).toBeCloseTo(1.826, 4);
    expect(p.boms[0].subcontractor).toBe('PCA');
    expect(p.boms[0].missing_prices).toBe(0);
    const france = p.prices.find((x: { channel: string }) => x.channel === 'FRANCE');
    expect(france.ratio).toBeCloseTo(13 / 1.826, 2);
  });

  it('une nouvelle nomenclature archive la précédente au lieu de la modifier', async () => {
    const v2 = await ok('POST', '/boms', { productSku: 'SN100', subcontractorCode: 'PCA', processingCost: 1.4,
      lines: [{ componentSku: 'POT100', qty: 1 }, { componentSku: 'CAPOT100', qty: 1 }, { componentSku: 'ETIQ-SN', qty: 1, scrapPct: 10 }] });
    expect(v2.version).toBe(2);
    const p = await ok('GET', '/products/SN100');
    expect(p.boms).toHaveLength(1);
    expect(p.boms[0].version).toBe(2);
  });

  it("refuse un fournisseur qui n'a pas le rôle fournisseur", async () => {
    const res = await call('POST', '/products/POT100/suppliers', { vendorCode: 'PCA', unitPrice: 1 });
    expect(res.statusCode).toBe(400);
  });

  it("une autre marque ne voit ni le produit ni ses coûts", async () => {
    expect((await call('GET', '/products/SN100', undefined, other)).statusCode).toBe(404);
  });
});

describe('ordre de fabrication chez le façonnier', () => {
  it('prévoit les composants, signale le manque, puis sort composants et produit fini ensemble', async () => {
    // Stock envoyé chez le façonnier (l'emplacement est créé avec le premier OF)
    const of = await ok('POST', '/production-orders', { productSku: 'SN100', subcontractorCode: 'PCA', qty: 1000 });
    expect(of.number).toBe('OF-000001');
    let detail = await ok('GET', `/production-orders/${of.number}`);
    const etiq = detail.lines.find((l: { sku: string }) => l.sku === 'ETIQ-SN');
    expect(Number(etiq.qty_planned)).toBe(1100);           // 10 % de perte
    expect(etiq.shortage).toBe(1100);                       // rien chez le façonnier
    for (const [sku, qty] of [['POT100', 1000], ['CAPOT100', 1000], ['ETIQ-SN', 1100]] as const)
      await ok('POST', '/stock/adjustments', { sku, locationCode: 'FAC-PCA', qty, reason: 'stock de départ chez PCA' });
    detail = await ok('GET', `/production-orders/${of.number}`);
    expect(detail.lines.every((l: { shortage: number }) => l.shortage === 0)).toBe(true);

    await ok('POST', `/production-orders/${of.number}/send`);
    await ok('POST', `/production-orders/${of.number}/complete`, { qtyProduced: 980, lotCode: 'L2612A', finishedOn: '2026-12-14',
      lines: [{ componentSku: 'POT100', qtyConsumed: 985 }] });

    const stock = await ok('GET', '/stock?location=FAC-PCA');
    const qty = (sku: string) => Number(stock.find((s: { sku: string }) => s.sku === sku)?.qty ?? 0);
    expect(qty('SN100')).toBe(980);
    expect(qty('POT100')).toBe(15);                        // consommation réelle saisie
    expect(qty('CAPOT100')).toBe(20);                      // 1000 × 980/1000 consommés
    expect(stock.find((s: { sku: string }) => s.sku === 'SN100').lot).toBe('L2612A');
    expect((await call('POST', `/production-orders/${of.number}/complete`, { qtyProduced: 1, lotCode: 'X', finishedOn: '2026-12-14' })).statusCode).toBe(409);
  });
});

describe('écart d’inventaire et perte constatée', () => {
  it("une perte exige le procès-verbal et reste distincte d'un écart d'inventaire", async () => {
    // Sans constat : refusée
    const sans = await call('POST', '/stock/adjustments', { sku: 'POT100', locationCode: 'FAC-PCA', qty: -5, reason: 'casse', type: 'loss' });
    expect(sans.statusCode).toBe(400);
    // Une perte ne peut pas être une entrée
    const entree = await call('POST', '/stock/adjustments', { sku: 'POT100', locationCode: 'FAC-PCA', qty: 5, reason: 'casse',
      type: 'loss', proofRef: 'PV-12', proofDate: '2026-12-15' });
    expect(entree.statusCode).toBe(400);
    await ok('POST', '/stock/adjustments', { sku: 'POT100', locationCode: 'FAC-PCA', qty: -5, reason: 'casse au déchargement',
      type: 'loss', proofRef: 'PV-12', proofDate: '2026-12-15' });
    await ok('POST', '/stock/adjustments', { sku: 'POT100', locationCode: 'FAC-PCA', qty: 2, reason: 'recomptage inventaire' });
    const { brandId, userId } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
    const kinds = await withContext({ brandId, userId }, (db) => db.query(`SELECT m.kind::text AS kind, m.proof_ref FROM stock_movements m JOIN products p ON p.id = m.product_id
      WHERE p.sku = 'POT100' AND m.reason IN ('casse au déchargement', 'recomptage inventaire') ORDER BY m.id`));
    expect(kinds.rows).toEqual([{ kind: 'loss', proof_ref: 'PV-12' }, { kind: 'adjustment', proof_ref: null }]);
  });
});
