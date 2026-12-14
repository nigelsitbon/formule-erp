import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { readXlsx } from '../src/import/xlsx.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
const file = readFileSync(new URL('./fixtures/modele-import-catalogue.xlsx', import.meta.url));
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let token = '';

const upload = (body: Buffer, query = '') => app.inject({ method: 'POST', url: `/import/catalogue${query}`, payload: body,
  headers: { authorization: `Bearer ${token}`, 'content-type': XLSX } });

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  token = (await app.inject({ method: 'POST', url: '/signup', payload: {
    brandName: 'Import', slug: 'import', name: 'Dir', email: 'dir@import.test', password: 'motdepasse-solide' } })).json().token;
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('import Excel du catalogue', () => {
  it('lit le classeur modèle', () => {
    const s = readXlsx(new Uint8Array(file));
    expect(Object.keys(s)).toEqual(['Tiers', 'Produits', 'Achats', 'Nomenclatures', 'Prix', 'Stock']);
    expect(s.Produits![0]![0]).toBe('Référence');
  });

  it("la simulation vérifie tout sans rien enregistrer", async () => {
    const res = await upload(file, '?dryRun=true');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, saved: false, counts: { tiers: 2, produits: 2, achats: 1, nomenclatures: 1, prix: 2, stock: 1 } });
    const products = await app.inject({ method: 'GET', url: '/products', headers: { authorization: `Bearer ${token}` } });
    expect(products.json()).toEqual([]);
  });

  it('enregistre, calcule le coût de revient, et un second import ne double rien', async () => {
    expect((await upload(file)).statusCode).toBe(201);
    const again = await upload(file);
    expect(again.statusCode).toBe(201);
    expect(again.json().counts.nomenclatures).toBeUndefined();   // nomenclature identique : pas de nouvelle version
    const p = (await app.inject({ method: 'GET', url: '/products/PF-001', headers: { authorization: `Bearer ${token}` } })).json();
    expect(p.boms).toHaveLength(1);
    expect(Number(p.boms[0].unit_cost)).toBeCloseTo(0.15 * 1.02 + 0.6, 4);    // prix au mille / 1000, 2 % de perte, façon
    const stock = (await app.inject({ method: 'GET', url: '/stock?sku=POT-50', headers: { authorization: `Bearer ${token}` } })).json();
    expect(stock).toEqual([{ sku: 'POT-50', name: 'Pot verre 50 ml', location: 'FAC-FACON1', lot: null, qty: '1000.0000' }]);
  });

  it("refuse un fichier qui n'est pas un classeur", async () => {
    expect((await upload(Buffer.from('pas un zip'))).statusCode).toBe(400);
  });
});
