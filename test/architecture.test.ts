import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool, withContext } from '../src/db/pool.js';
import { round2 } from '../src/routes/sales.js';

// Garde-fous d'architecture (revue du 18/12/2026, fiche technique 07). Ces tests échouent si quelqu'un
// ajoute une table sans isolation, rend le journal de stock modifiable, laisse un trou dans la numérotation des factures,
// ou rejoue deux fois une opération qui porte une clé d'idempotence. Données fictives.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let brandId = '';

type Method = 'GET' | 'POST' | 'PUT';
async function call(method: Method, path: string, payload?: object, headers: Record<string, string> = {}) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${dir}`, ...headers } });
}
async function ok(method: Method, path: string, payload?: object, headers: Record<string, string> = {}) {
  const res = await call(method, path, payload, headers);
  expect(res.statusCode, `${method} ${path} : ${res.body}`).toBeLessThan(300);
  return res.body ? res.json() : null;
}
const sql = (q: string, params: unknown[] = []) => withContext({ brandId }, async (db) => (await db.query(q, params)).rows);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  const s = (await app.inject({ method: 'POST', url: '/signup', payload: {
    brandName: 'Archi', slug: 'archi', name: 'Dir', email: 'dir@archi.test', password: 'motdepasse-solide' } })).json();
  dir = s.token;
  brandId = s.brandId;
  await ok('POST', '/parties', { code: 'C1', name: 'Client fictif', roles: ['customer'], country: 'FR', paymentTerm: '30J' });
  await ok('POST', '/products', { sku: 'P1', name: 'Produit fictif', kind: 'finished' });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'P1', unitPrice: 10 });
  await ok('POST', '/stock/adjustments', { sku: 'P1', locationCode: 'DEPOT', qty: 100, lotCode: 'A', reason: 'stock de départ' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

async function shippedOrder(qty = 1) {
  const o = await ok('POST', '/orders', { customer: 'C1', lines: [{ sku: 'P1', qty }] });
  await ok('POST', `/orders/${o.number}/confirm`);
  await ok('POST', `/orders/${o.number}/ship`, {});
  return o.number as string;
}

describe('isolation entre marques', () => {
  it('toutes les tables ont l’isolation activée et forcée, avec une règle', async () => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    const rows = (await c.query<{ t: string; rls: boolean; force: boolean; policies: number; brand: boolean; uses_brand: boolean }>(
      `SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
              (SELECT COUNT(*) FROM pg_policy p WHERE p.polrelid = c.oid)::int AS policies,
              EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'brand_id' AND NOT a.attisdropped) AS brand,
              EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND pg_get_expr(p.polqual, p.polrelid) LIKE '%app_brand()%') AS uses_brand
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'`)).rows;
    await c.end();
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter((r) => !r.rls || !r.force || r.policies === 0).map((r) => r.t)).toEqual([]);
    // Une table qui porte brand_id filtre sur la marque courante (auth_sessions et memberships filtrent aussi sur l'utilisateur).
    expect(rows.filter((r) => r.brand && !r.uses_brand).map((r) => r.t)).toEqual([]);
  });

  it('sans contexte de marque, aucune ligne métier n’est visible', async () => {
    const rows = await withContext({}, async (db) => (await db.query('SELECT COUNT(*)::int AS n FROM stock_movements')).rows[0]);
    expect(rows.n).toBe(0);
  });
});

describe('journal de stock et pièces comptables inaltérables', () => {
  it('un mouvement de stock ne se modifie pas et ne s’efface pas', async () => {
    await expect(sql('UPDATE stock_movements SET qty = 1000')).rejects.toThrow(/ajout seul/);
    await expect(sql('DELETE FROM stock_movements')).rejects.toThrow(/ajout seul/);
  });

  it('une facture émise est figée ; seul son état peut changer', async () => {
    const n = await shippedOrder();
    const inv = await ok('POST', `/orders/${n}/invoice`);
    await expect(sql('UPDATE invoices SET total_net = 1 WHERE number = $1', [inv.number])).rejects.toThrow(/ne se modifie plus/);
    await expect(sql('DELETE FROM invoices WHERE number = $1', [inv.number])).rejects.toThrow(/ne s'efface pas/);
    await expect(sql('UPDATE invoice_lines SET amount_net = 0')).rejects.toThrow(/Pièce comptable/);
    await ok('POST', `/invoices/${inv.number}/payments`, { amount: 1 });
    await expect(sql('DELETE FROM payment_allocations')).rejects.toThrow(/Pièce comptable/);
    await expect(sql('UPDATE payments SET amount = 0')).rejects.toThrow(/Pièce comptable/);
    await sql(`UPDATE invoices SET status = 'issued' WHERE number = $1`, [inv.number]);
  });

  it('une facture incohérente (total ≠ lignes) est refusée au moment de valider', async () => {
    const party = (await sql(`SELECT id FROM parties WHERE code = 'C1'`))[0].id;
    await expect(withContext({ brandId }, async (db) => {
      const i = (await db.query(`INSERT INTO invoices (brand_id, number, party_id, status, total_net, total_tax, total_gross)
                                 VALUES (app_brand(), next_number('invoice', 'FA'), $1, 'issued', 10, 0, 10) RETURNING id`, [party])).rows[0];
      await db.query(`INSERT INTO invoice_lines (brand_id, invoice_id, description, qty, unit_price, vat_rate, amount_net)
                      VALUES (app_brand(), $1, 'x', 1, 9, 0, 9)`, [i.id]);
    })).rejects.toThrow(/différent de la somme des lignes/);
  });

  it('une facture ne peut pas être antidatée par rapport à la précédente', async () => {
    const party = (await sql(`SELECT id FROM parties WHERE code = 'C1'`))[0].id;
    await expect(sql(`INSERT INTO invoices (brand_id, number, party_id, issued_on) VALUES (app_brand(), 'FA-X', $1, '2020-01-01')`, [party]))
      .rejects.toThrow(/antidatée/);
  });
});

describe('numérotation des factures sans trou', () => {
  it('une transaction annulée ne consomme pas de numéro', async () => {
    const before = (await sql(`SELECT next_value FROM number_sequences WHERE doc_type = 'invoice'`))[0].next_value;
    await expect(withContext({ brandId }, async (db) => {
      await db.query(`SELECT next_number('invoice', 'FA')`);
      throw new Error('panne simulée après numérotation');
    })).rejects.toThrow(/panne simulée/);
    expect((await sql(`SELECT next_value FROM number_sequences WHERE doc_type = 'invoice'`))[0].next_value).toBe(before);
  });

  it('dix factures en même temps reçoivent dix numéros qui se suivent, sans doublon ni trou', async () => {
    const orders: string[] = [];
    for (let k = 0; k < 10; k++) orders.push(await shippedOrder());
    const res = await Promise.all(orders.map((n) => call('POST', `/orders/${n}/invoice`)));
    expect(res.map((r) => r.statusCode)).toEqual(Array(10).fill(201));
    const nums = (await sql(`SELECT number FROM invoices ORDER BY number`)).map((r) => Number(String(r.number).slice(3)));
    expect(nums).toEqual(Array.from({ length: nums.length }, (_, k) => k + 1));
  });
});

describe('idempotence', () => {
  it('la même clé rejouée ne crée qu’un acompte ; une autre demande avec la même clé est refusée', async () => {
    const o = await ok('POST', '/orders', { customer: 'C1', paymentTerm: 'AE100', lines: [{ sku: 'P1', qty: 2 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    const key = { 'idempotency-key': 'acompte-test-0001' };
    const first = await call('POST', `/orders/${o.number}/deposits`, { amount: 10 }, key);
    const again = await call('POST', `/orders/${o.number}/deposits`, { amount: 10 }, key);
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json()).toEqual(first.json());
    expect((await call('POST', `/orders/${o.number}/deposits`, { amount: 11 }, key)).statusCode).toBe(422);
    expect((await ok('GET', `/orders/${o.number}`)).deposits).toHaveLength(1);
  });

  it('deux envois simultanés avec la même clé : un seul paiement', async () => {
    const o = await ok('POST', '/orders', { customer: 'C1', paymentTerm: 'AE100', lines: [{ sku: 'P1', qty: 2 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    const key = { 'idempotency-key': 'acompte-simultane-01' };
    const res = await Promise.all([1, 2, 3].map(() => call('POST', `/orders/${o.number}/deposits`, { amount: 5 }, key)));
    expect(res.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect((await ok('GET', `/orders/${o.number}`)).deposits).toHaveLength(1);
  });

  it('une opération en échec ne garde pas la clé : on peut réessayer', async () => {
    const key = { 'idempotency-key': 'facture-a-reessayer' };
    const o = await ok('POST', '/orders', { customer: 'C1', lines: [{ sku: 'P1', qty: 1 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    expect((await call('POST', `/orders/${o.number}/invoice`, undefined, key)).statusCode).toBe(409);
    await ok('POST', `/orders/${o.number}/ship`, {});
    expect((await call('POST', `/orders/${o.number}/invoice`, undefined, key)).statusCode).toBe(201);
  });
});

describe('sorties de stock contrôlées', () => {
  it('on ne sort pas plus que le physique d’un lot', async () => {
    const res = await call('POST', '/stock/adjustments', { sku: 'P1', locationCode: 'DEPOT', lotCode: 'A', qty: -10000, reason: 'erreur de saisie' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('Stock insuffisant');
  });

  it('un inventaire en baisse ramène les réservations libres au physique : le manque redevient du reliquat', async () => {
    await ok('POST', '/products', { sku: 'P2', name: 'Autre produit fictif', kind: 'finished' });
    await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'P2', unitPrice: 5 });
    await ok('POST', '/stock/adjustments', { sku: 'P2', locationCode: 'DEPOT', qty: 10, lotCode: 'B', reason: 'stock de départ' });
    const o = await ok('POST', '/orders', { customer: 'C1', lines: [{ sku: 'P2', qty: 10 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    await ok('POST', '/stock/adjustments', { sku: 'P2', locationCode: 'DEPOT', lotCode: 'B', qty: -4, reason: 'inventaire tournant' });
    const d = await ok('GET', `/orders/${o.number}`);
    expect(Number(d.lines[0].qty_reserved)).toBe(6);
    expect(d.lines[0].qty_backorder).toBe(4);
  });
});

describe('arrondis au centime', () => {
  it('arrondit le demi-centime vers le haut malgré les flottants', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(-1.005)).toBe(-1.01);
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(round2(2.675)).toBe(2.68);
    expect(round2(1e-9)).toBe(0);
  });
});
