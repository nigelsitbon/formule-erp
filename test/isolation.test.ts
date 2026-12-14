import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool, withContext } from '../src/db/pool.js';

// Base de test dédiée, connectée avec un compte NON super-utilisateur (comme sur Scalingo).
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });

async function resetDb() {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
}

async function signup(slug: string) {
  const res = await app.inject({
    method: 'POST', url: '/signup',
    payload: { brandName: `Marque ${slug}`, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { token: string; brandId: string };
}

let a: { token: string; brandId: string };
let b: { token: string; brandId: string };

beforeAll(async () => {
  await resetDb();
  await migrate(url);
  getPool(url);
  a = await signup('alpha');
  b = await signup('beta');
  for (const [m, sku] of [[a, 'A-001'], [b, 'B-001']] as const) {
    const res = await app.inject({
      method: 'POST', url: '/products', headers: { authorization: `Bearer ${m.token}` },
      payload: { sku, name: `Huile ${sku}`, kind: 'finished', volume: 100, volumeUnit: 'ml', listPrice: 32 },
    });
    expect(res.statusCode).toBe(201);
  }
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('isolation entre marques', () => {
  it("une marque ne voit que ses produits par l'API", async () => {
    const res = await app.inject({ method: 'GET', url: '/products', headers: { authorization: `Bearer ${a.token}` } });
    expect(res.json().map((p: { sku: string }) => p.sku)).toEqual(['A-001']);
  });

  it('la base filtre même une requête SQL sans WHERE', async () => {
    const rows = await withContext({ brandId: b.brandId }, async (db) => (await db.query('SELECT sku FROM products')).rows);
    expect(rows).toEqual([{ sku: 'B-001' }]);
  });

  it('sans contexte de marque, aucune ligne visible (échec fermé)', async () => {
    const rows = await withContext({}, async (db) => (await db.query('SELECT sku FROM products')).rows);
    expect(rows).toEqual([]);
  });

  it("impossible d'écrire dans une autre marque", async () => {
    await expect(withContext({ brandId: a.brandId }, (db) =>
      db.query(`INSERT INTO products (brand_id, sku, name, kind) VALUES ($1, 'X', 'X', 'finished')`, [b.brandId]),
    )).rejects.toThrow(/row-level security/);
  });

  it("le compte de connexion n'est pas super-utilisateur (sinon l'isolation serait contournée)", async () => {
    const r = await getPool().query(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`);
    expect(r.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});

describe('fondations métier', () => {
  it("le stock se calcule depuis les mouvements, et un ajustement exige un motif", async () => {
    await withContext({ brandId: a.brandId }, async (db) => {
      const p = (await db.query(`SELECT id FROM products WHERE sku = 'A-001'`)).rows[0].id;
      const loc = (await db.query(`INSERT INTO locations (brand_id, code, name, kind) VALUES (app_brand(), 'DEP1', 'Dépôt', 'warehouse') RETURNING id`)).rows[0].id;
      const lot = (await db.query(`INSERT INTO lots (brand_id, product_id, code) VALUES (app_brand(), $1, 'L24A') RETURNING id`, [p])).rows[0].id;
      await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind) VALUES (app_brand(), $1, $2, $3, 120, 'receipt')`, [p, loc, lot]);
      await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind) VALUES (app_brand(), $1, $2, $3, -20, 'shipment')`, [p, loc, lot]);
      const level = (await db.query(`SELECT qty FROM stock_levels WHERE product_id = $1`, [p])).rows[0];
      expect(Number(level.qty)).toBe(100);
      await expect(db.query(`SAVEPOINT s; INSERT INTO stock_movements (brand_id, product_id, location_id, qty, kind) VALUES (app_brand(), '${p}', '${loc}', -5, 'adjustment')`))
        .rejects.toThrow(/check constraint/);
      await db.query('ROLLBACK TO SAVEPOINT s');
    });
  });

  it('la numérotation est propre à chaque marque', async () => {
    const na = await withContext({ brandId: a.brandId }, async (db) => (await db.query(`SELECT next_number('order', 'CDE') AS n`)).rows[0].n);
    const nb = await withContext({ brandId: b.brandId }, async (db) => (await db.query(`SELECT next_number('order', 'CDE') AS n`)).rows[0].n);
    const na2 = await withContext({ brandId: a.brandId }, async (db) => (await db.query(`SELECT next_number('order', 'CDE') AS n`)).rows[0].n);
    expect([na, nb, na2]).toEqual(['CDE-000001', 'CDE-000001', 'CDE-000002']);
  });

  it('connexion : retrouve sa marque et refuse un mauvais mot de passe', async () => {
    const ok = await app.inject({ method: 'POST', url: '/login', payload: { email: 'dir@alpha.test', password: 'motdepasse-solide' } });
    expect(ok.json().brands).toEqual(['alpha']);
    const ko = await app.inject({ method: 'POST', url: '/login', payload: { email: 'dir@alpha.test', password: 'faux-mot-de-passe' } });
    expect(ko.statusCode).toBe(401);
  });
});
