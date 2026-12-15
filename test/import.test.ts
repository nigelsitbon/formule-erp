import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { readXlsx } from '../src/import/xlsx.js';
import { makeXlsx } from './helpers/xlsx.js';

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
    expect(res.json()).toMatchObject({ ok: true, saved: false, counts: { tiers: 2, produits: 2, achats: 1, nomenclatures: 1, prix: 3, stock: 1 } });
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

  it('détaille chaque ligne : création, mise à jour avec le détail, inchangée', async () => {
    const res = (await upload(file, '?dryRun=true')).json();
    expect(res.summary.produits).toEqual({ create: 0, update: 0, unchanged: 2, error: 0 });
    expect(res.rows.find((r: { key: string }) => r.key === 'PF-001')).toMatchObject({ spec: 'produits', action: 'unchanged', label: 'Crème mains 50 ml' });
  });

  it("propose la correspondance des colonnes d'un classeur d'une autre marque, puis importe avec celle choisie", async () => {
    const other = makeXlsx({
      Articles: [['Code article', 'Désig. commerciale', 'Nature', 'Gamme'], ['X-1', 'Baume lèvres', 'PF', 'Soin'], ['PF-001', 'Crème mains 50 ml v2', 'produit fini', 'Rose']],
      'Tarifs 2027': [['Article', 'Circuit', 'PV HT'], ['X-1', 'FRANCE', '6,5']],
    });
    const a = await app.inject({ method: 'POST', url: '/import/catalogue/analyze', payload: other, headers: { authorization: `Bearer ${token}`, 'content-type': XLSX } });
    expect(a.statusCode).toBe(200);
    const { mapping, sheets } = a.json();
    expect(sheets.map((s: { name: string }) => s.name)).toEqual(['Articles', 'Tarifs 2027']);
    expect(mapping.produits).toEqual({ sheet: 'Articles', columns: expect.objectContaining({ sku: 0, kind: 2, range: 3, name: null }) });
    expect(mapping.prix).toMatchObject({ sheet: 'Tarifs 2027', columns: { sku: 0, channel: 1, price: 2 } });

    // Sans la colonne du nom (champ obligatoire), l'import est refusé avec un message clair.
    const refused = await upload(other, `?dryRun=true&mapping=${encodeURIComponent(JSON.stringify(mapping))}`);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toContain('Nom');

    mapping.produits.columns.name = 1;
    const res = (await upload(other, `?dryRun=true&mapping=${encodeURIComponent(JSON.stringify(mapping))}`)).json();
    expect(res.ok).toBe(true);
    expect(res.rows.filter((r: { spec: string }) => r.spec === 'produits')).toEqual([
      expect.objectContaining({ key: 'X-1', action: 'create', label: 'Baume lèvres' }),
      expect.objectContaining({ key: 'PF-001', action: 'update', detail: 'nom Crème mains 50 ml → Crème mains 50 ml v2' }),
    ]);
    expect(res.rows.find((r: { spec: string }) => r.spec === 'prix')).toMatchObject({ key: 'X-1 · FRANCE', action: 'create', label: '6,50 € HT' });
  });

  it('recode les nouveaux articles selon la codification et garde l’ancien code, reconnu partout', async () => {
    const bc = makeXlsx({
      Articles: [['Code article', 'Désignation', 'Nature'], ['AR009001', 'Gommage sucre 200 ml', 'PF'], ['POT-200', 'Pot 200 ml', 'AC']],
      Tarifs: [['Article', 'Circuit', 'PV HT'], ['AR009001', 'FRANCE', '18']],
      Nomenclatures: [['Produit', 'Composant', 'Quantité'], ['AR009001', 'POT-200', '1']],
    });
    const mapping = (await app.inject({ method: 'POST', url: '/import/catalogue/analyze', payload: bc, headers: { authorization: `Bearer ${token}`, 'content-type': XLSX } })).json().mapping;
    const q = `?recode=true&mapping=${encodeURIComponent(JSON.stringify(mapping))}`;
    const first = (await upload(bc, q)).json();
    expect(first.saved).toBe(true);
    const created = first.rows.filter((r: { spec: string }) => r.spec === 'produits');
    expect(created).toEqual([
      expect.objectContaining({ key: 'PF-00002', action: 'create', label: 'Gommage sucre 200 ml · ancienne réf. AR009001' }),
      expect.objectContaining({ key: 'AC-00001', action: 'create' }),
    ]);
    const auth = { authorization: `Bearer ${token}` };
    // PF-001 existe déjà (test précédent) : le numéro suivant est 2. La fiche s'ouvre par l'ancien code, le prix et la nomenclature sont rattachés au nouveau
    const sheet = (await app.inject({ method: 'GET', url: '/products/AR009001', headers: auth })).json();
    expect(sheet.product).toMatchObject({ sku: 'PF-00002', legacy_ref: 'AR009001' });
    expect(sheet.prices[0]).toMatchObject({ channel: 'FRANCE' });
    expect(sheet.boms[0].lines[0].sku).toBe('AC-00001');
    const hits = (await app.inject({ method: 'GET', url: '/products/search?q=ar009001', headers: auth })).json();
    expect(hits[0]).toMatchObject({ sku: 'PF-00002', legacy_ref: 'AR009001' });
    // réimport du même fichier : les codes restent figés, rien n'est créé en double
    const again = (await upload(bc, q)).json();
    expect(again.summary.produits).toMatchObject({ create: 0, unchanged: 2 });
    expect(again.summary.nomenclatures).toMatchObject({ create: 0 });
  });

  it("refuse un fichier qui n'est pas un classeur", async () => {
    expect((await upload(Buffer.from('pas un zip'))).statusCode).toBe(400);
  });
});
