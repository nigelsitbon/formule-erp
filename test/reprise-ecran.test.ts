import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { resetRepriseJob, waitReprise } from '../src/routes/reprise.js';

// Paramètres > Reprise BC : lancée depuis l'écran, réservée aux comptes autorisés, essai à blanc obligatoire avant chargement.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123', signupOpen: true });
let admin = '';
let other = '';
const call = (method: 'GET' | 'POST', path: string, t: string, payload?: object) =>
  app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query(`DROP SCHEMA IF EXISTS bcmirror CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;
    CREATE SCHEMA bcmirror; SET search_path = bcmirror;
    CREATE TABLE items (number text, displayname text, itemcategorycode text, baseunitofmeasurecode text, type text, blocked int, gtin text, inventory real, unitprice real, unitcost real);
    CREATE TABLE item_attributes (itemnumber text, attributename text, valuetext text);
    CREATE TABLE itemledgerentries (itemnumber text, postingdate text, entrytype text, documentnumber text, quantity real);
    CREATE TABLE locations (code text, displayname text, city text);
    CREATE TABLE vendors (number text, displayname text, country text, email text, blocked text);
    CREATE TABLE vendorledgerentries (vendorno text, postingdate text);
    CREATE TABLE customers (number text, displayname text, country text, email text, blocked text);
    CREATE TABLE salesinvoices (customernumber text, invoicedate text, shortcutdimension1code text, totalamountexcludingtax real);
    INSERT INTO items VALUES ('AR1', 'COFFRET', 'PF COFFRET CORPS', 'UNITE', 'Inventory', 0, '', 3, 10, 2), ('AR2', 'EDP 50ML', 'PF CORPS EDP', 'UNITE', 'Inventory', 0, '', 7, 0, 1);
    INSERT INTO itemledgerentries VALUES ('AR1', '2026-12-01', 'Output', 'OFL1', 10), ('AR2', '2026-12-01', 'Consumption', 'OFL1', -20);
    INSERT INTO locations VALUES ('1LEROY', 'LE ROY LOGISTIQUE', 'ORMES');
    INSERT INTO customers VALUES ('C1', 'CLIENT', 'FR', 'c@x.test', '_x0020_');`);
  await c.end();
  await migrate(url);
  getPool(url);
  for (const slug of ['adm', 'autre']) {
    const res = await app.inject({ method: 'POST', url: '/signup', payload: {
      brandName: slug, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' } });
    if (slug === 'adm') admin = res.json().token; else other = res.json().token;
  }
  process.env.BC_MIRROR_URL = `${url}?options=-c%20search_path%3Dbcmirror`;
  process.env.REPRISE_ADMINS = 'Dir@adm.test';
  resetRepriseJob();
});

afterAll(async () => {
  delete process.env.BC_MIRROR_URL;
  delete process.env.REPRISE_ADMINS;
  await app.close();
  await closePool();
});

describe('reprise BC depuis l’écran', () => {
  it("n'existe que pour les comptes autorisés", async () => {
    expect((await call('GET', '/reprise-bc', other)).statusCode).toBe(404);
    expect((await call('POST', '/reprise-bc/run', other, { mode: 'dry_run' })).statusCode).toBe(404);
    expect((await call('GET', '/me', other)).json().repriseBc).toBe(false);
    expect((await call('GET', '/me', admin)).json().repriseBc).toBe(true);
  });

  it('exige un essai à blanc réussi avant de charger, puis charge dans la marque de reprise', async () => {
    expect((await call('POST', '/reprise-bc/run', admin, { mode: 'load' })).statusCode).toBe(409);
    expect((await call('POST', '/reprise-bc/run', admin, { mode: 'dry_run' })).statusCode).toBe(202);
    await waitReprise();
    const dry = (await call('GET', '/reprise-bc', admin)).json().job;
    expect(dry).toMatchObject({ mode: 'dry_run', running: false, error: null, allOk: true });
    const xlsx = await call('GET', '/reprise-bc/anomalies.xlsx', admin);
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');

    expect((await call('POST', '/reprise-bc/run', admin, { mode: 'load' })).statusCode).toBe(202);
    await waitReprise();
    expect((await call('GET', '/reprise-bc', admin)).json().job).toMatchObject({ mode: 'load', allOk: true });
    const me = (await call('GET', '/me', admin)).json();
    expect(me.brands.map((b: { slug: string }) => b.slug)).toContain('lsds-reprise');
    const sw = await call('POST', '/switch-brand', admin, { brandSlug: 'lsds-reprise' });
    const products = (await call('GET', '/products', sw.json().token)).json();
    expect(products.map((p: { sku: string }) => p.sku).sort()).toEqual(['AR1', 'AR2']);
  });
});
