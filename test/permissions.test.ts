import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';

// Droits par rôle : la direction voit les coûts, le commercial non, et la direction peut régler la matrice.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let sales = '';
let marketing = '';

const call = (t: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${t}` } });
const login = async (email: string) =>
  (await app.inject({ method: 'POST', url: '/login', payload: { email, password: 'motdepasse-provisoire' } })).json().token as string;

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  dir = (await app.inject({ method: 'POST', url: '/signup', payload: {
    brandName: 'Lab', slug: 'lab', name: 'Dir', email: 'dir@lab.test', password: 'motdepasse-solide' } })).json().token;
  for (const [email, roles] of [['vente@lab.test', ['commercial']], ['mkt@lab.test', ['marketing']]] as const) {
    const r = await call(dir, 'PUT', '/settings/members', { email, name: email, roles, password: 'motdepasse-provisoire' });
    expect(r.statusCode).toBe(204);
  }
  sales = await login('vente@lab.test');
  marketing = await login('mkt@lab.test');
  await call(dir, 'POST', '/parties', { code: 'VERRE', name: 'Verrier', roles: ['vendor'] });
  await call(dir, 'POST', '/parties', { code: 'FAC', name: 'Façonnier', roles: ['subcontractor'] });
  await call(dir, 'POST', '/products', { sku: 'POT', name: 'Pot', kind: 'component', lotTracked: false });
  await call(dir, 'POST', '/products', { sku: 'PF', name: 'Crème', kind: 'finished' });
  await call(dir, 'POST', '/products/POT/suppliers', { vendorCode: 'VERRE', unitPrice: 0.5 });
  await call(dir, 'POST', '/boms', { productSku: 'PF', subcontractorCode: 'FAC', processingCost: 1, lines: [{ componentSku: 'POT', qty: 1 }] });
  await call(dir, 'PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'PF', unitPrice: 9 });
  await call(dir, 'POST', '/locations', { code: 'DEPOT', name: 'Dépôt', kind: 'warehouse' });
  await call(dir, 'POST', '/stock/adjustments', { sku: 'PF', locationCode: 'DEPOT', qty: 10, reason: 'stock de départ' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('droits par rôle', () => {
  it('la direction voit coûts, coefficient et prix fournisseurs', async () => {
    const p = (await call(dir, 'GET', '/products/PF')).json();
    expect(Number(p.boms[0].unit_cost)).toBe(1.5);
    expect(p.prices[0].ratio).toBe(6);
    expect(p.suppliers).toEqual([]);              // PF n'a pas de fournisseur direct, mais le bloc est servi
  });

  it("le commercial reçoit la fiche sans aucun coût : ni nomenclature, ni coefficient, ni prix d'achat", async () => {
    const res = await call(sales, 'GET', '/products/PF');
    expect(res.statusCode).toBe(200);
    const body = res.body;
    expect(body).not.toContain('unit_cost');
    expect(body).not.toContain('ratio');
    expect(body).not.toContain('0.5');
    const p = res.json();
    expect(p.boms).toBeUndefined();
    expect(Number(p.prices[0].unit_price)).toBe(9);
    expect(p.stock).toHaveLength(1);
  });

  it('le serveur refuse les actions hors droits', async () => {
    expect((await call(sales, 'PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'PF', unitPrice: 1 })).statusCode).toBe(403);
    expect((await call(sales, 'POST', '/boms', { productSku: 'PF', lines: [{ componentSku: 'POT', qty: 1 }] })).statusCode).toBe(403);
    expect((await call(sales, 'GET', '/settings/permissions')).statusCode).toBe(403);
    expect((await call(marketing, 'PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'PF', unitPrice: 9.5 })).statusCode).toBe(204);
  });

  it('les menus suivent les droits', async () => {
    const menus = (t: string) => call(t, 'GET', '/me').then((r) => r.json().menus.map((m: { key: string }) => m.key));
    expect(await menus(dir)).toEqual(['home', 'sales', 'catalogue', 'production', 'stock', 'purchasing', 'parties', 'settings']);
    expect(await menus(marketing)).toEqual(['home', 'sales', 'catalogue', 'stock', 'parties']);
  });

  it('la direction retire le stock au marketing : menu et données disparaissent aussitôt', async () => {
    expect((await call(dir, 'PUT', '/settings/permissions', { role: 'marketing', domain: 'stock', level: 'none' })).statusCode).toBe(204);
    const me = (await call(marketing, 'GET', '/me')).json();
    expect(me.menus.map((m: { key: string }) => m.key)).not.toContain('stock');
    expect((await call(marketing, 'GET', '/stock')).statusCode).toBe(403);
    expect((await call(marketing, 'GET', '/products/PF')).json().stock).toBeUndefined();
  });

  it('personne ne peut retirer ses droits à la direction', async () => {
    expect((await call(dir, 'PUT', '/settings/permissions', { role: 'direction', domain: 'costs', level: 'none' })).statusCode).toBe(400);
    expect((await call(dir, 'PUT', '/settings/members', { email: 'dir@lab.test', name: 'Dir', roles: ['commercial'] })).statusCode).toBe(400);
  });

  it('chaque consultation des coûts est journalisée', async () => {
    await call(dir, 'GET', '/products/PF');
    const pool = getPool();
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const brand = (await call(dir, 'GET', '/me')).json().brand.id;
      await c.query(`SELECT set_config('app.brand_id', $1, true)`, [brand]);
      const n = (await c.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action = 'view_costs'`)).rows[0].n;
      expect(n).toBeGreaterThanOrEqual(2);
      await c.query('ROLLBACK');
    } finally { c.release(); }
  });
});
