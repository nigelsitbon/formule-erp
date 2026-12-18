import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool, withContext } from '../src/db/pool.js';

// Les trois manques du parcours commande → facture, données fictives :
// 1. écart signalé par le dépôt : le stock suit (resté en rayon, à vérifier, manquant, abîmé), puis l'écart se règle ;
// 2. conditions de paiement créées et modifiées à l'écran, avec leurs règles ;
// 3. facture d'acompte séparée, payée par l'acompte, déduite de la facture finale.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let other = '';
let commercial = '';
let brandId = '';

type Method = 'GET' | 'POST' | 'PUT';
async function call(method: Method, path: string, payload?: object, t = dir) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: Method, path: string, payload?: object, t = dir) {
  const res = await call(method, path, payload, t);
  expect(res.statusCode, `${method} ${path} : ${res.body}`).toBeLessThan(300);
  return res.body ? res.json() : null;
}
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const today = () => plusDays(0);
async function stockAt(sku: string) {
  const rows: { location: string; qty: string }[] = await ok('GET', `/stock?sku=${sku}`);
  const by: Record<string, number> = {};
  for (const r of rows) by[r.location] = (by[r.location] ?? 0) + Number(r.qty);
  return by;
}

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  for (const slug of ['complements', 'voisine2']) {
    const res = await app.inject({ method: 'POST', url: '/signup', payload: {
      brandName: slug, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' } });
    if (slug === 'complements') { dir = res.json().token; brandId = res.json().brandId; } else other = res.json().token;
  }
  await ok('PUT', '/settings/members', { email: 'com@complements.test', name: 'Com', roles: ['commercial'], password: 'motdepasse-solide' });
  commercial = (await app.inject({ method: 'POST', url: '/login', payload: { email: 'com@complements.test', password: 'motdepasse-solide' } })).json().token;
  await ok('POST', '/parties', { code: 'SPA', name: 'Spa fictif', roles: ['customer'], country: 'FR', paymentTerm: 'AC30', billingAddress: '1 rue Fictive, Lyon' });
  await ok('POST', '/parties', { code: 'EXP', name: 'Distributeur fictif', roles: ['distributor'], country: 'AE', channelCode: 'EXPORT', paymentTerm: '30J' });
  await ok('POST', '/products', { sku: 'GOM', name: 'Gommage fictif 200 ml', kind: 'finished' });
  await ok('POST', '/products', { sku: 'BEU', name: 'Beurre fictif 150 ml', kind: 'finished' });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'GOM', unitPrice: 12.35 });
  await ok('PUT', '/channel-prices', { channelCode: 'EXPORT', productSku: 'GOM', unitPrice: 6 });
  await ok('PUT', '/channel-prices', { channelCode: 'EXPORT', productSku: 'BEU', unitPrice: 8 });
  await ok('POST', '/stock/adjustments', { sku: 'GOM', locationCode: 'DEPOT', qty: 500, lotCode: 'G1', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'BEU', locationCode: 'DEPOT', qty: 100, lotCode: 'B1', reason: 'stock de départ' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('écart signalé par le dépôt : le stock suit', () => {
  it('chaque cause d’écart bouge le stock comme il faut, et le non-parti redevient du reliquat', async () => {
    await ok('POST', '/orders', { customer: 'EXP', lines: [{ sku: 'GOM', qty: 40 }, { sku: 'BEU', qty: 20 }] });
    await ok('POST', '/orders/CD-000001/confirm');
    await ok('POST', '/orders/CD-000001/shipments', {});
    // GOM : 30 partis, 4 restés en rayon (camion plein), 3 introuvables, 3 abîmés → trois lignes de confirmation pour un même lot.
    // BEU : absent du retour dépôt → mis de côté « à vérifier » par défaut.
    const o = await ok('POST', '/shipments/BL-000001/confirm', { lines: [
      { sku: 'GOM', qty: 30, reason: 'Camion plein', action: 'kept' },
    ] });
    const gom = o.shipments[0].lines.find((l: { sku: string }) => l.sku === 'GOM');
    expect(gom).toMatchObject({ qty_requested: 40, qty_shipped: 30, gap_reason: 'Camion plein' });
    const beu = o.shipments[0].lines.find((l: { sku: string }) => l.sku === 'BEU');
    expect(beu).toMatchObject({ qty_shipped: 0, gap_reason: 'Absent de la confirmation du dépôt' });
    expect(await stockAt('GOM')).toEqual({ DEPOT: 470 });
    expect(await stockAt('BEU')).toEqual({ DEPOT: 80, 'DEPOT-ECARTS': 20 });
    // Le non-parti redevient du reliquat ; le stock « à vérifier » n'est plus disponible à la vente.
    const d = await ok('GET', '/orders/CD-000001');
    expect(d.lines.map((l: { sku: string; qty_backorder: number }) => [l.sku, l.qty_backorder])).toEqual([['GOM', 10], ['BEU', 20]]);
    const cat = await ok('GET', '/sales/catalogue?channel=EXPORT');
    expect(Number(cat.find((p: { sku: string }) => p.sku === 'BEU').available)).toBe(80);
  });

  it('un manquant sort du stock, un abîmé part en défectueux, à la confirmation même', async () => {
    await ok('POST', '/orders', { customer: 'EXP', lines: [{ sku: 'GOM', qty: 10 }] });
    await ok('POST', '/orders/CD-000002/confirm');
    await ok('POST', '/orders/CD-000002/shipments', {});
    expect((await call('POST', '/shipments/BL-000002/confirm', { lines: [{ sku: 'GOM', qty: 8, action: 'detruit' }] })).statusCode).toBe(400);
    await ok('POST', '/shipments/BL-000002/confirm', { lines: [{ sku: 'GOM', qty: 8, reason: 'Introuvable en rayon', action: 'missing' }] });
    expect(await stockAt('GOM')).toEqual({ DEPOT: 460 });
    await ok('POST', '/orders/CD-000002/shipments', {});
    await ok('POST', '/shipments/BL-000003/confirm', { lines: [{ sku: 'GOM', qty: 0, reason: 'Pots fendus', action: 'damaged' }] });
    expect(await stockAt('GOM')).toEqual({ DEPOT: 458, 'DEPOT-DEFECT': 2 });
  });

  it('la liste des écarts à vérifier ; on les règle en répartissant retrouvé, manquant, abîmé', async () => {
    const gaps = await ok('GET', '/stock/gaps');
    expect(gaps).toEqual([expect.objectContaining({ shipment: 'BL-000001', sku: 'BEU', lot: 'B1', qty: '20.0000', customer: 'EXP' })]);
    expect((await call('POST', '/shipments/BL-000001/gaps', { sku: 'BEU', found: 10 })).statusCode).toBe(400);
    expect((await call('POST', '/shipments/BL-000001/gaps', { sku: 'BEU', found: 15, missing: 5 })).json().error).toContain('motif');
    expect((await call('POST', '/shipments/BL-000001/gaps', { sku: 'BEU', found: 20 }, other)).statusCode).toBe(404);
    await ok('POST', '/shipments/BL-000001/gaps', { sku: 'BEU', found: 15, missing: 3, damaged: 2, note: 'Inventaire du 18/12 au dépôt' });
    expect(await stockAt('BEU')).toEqual({ DEPOT: 95, 'DEPOT-DEFECT': 2 });
    expect(await ok('GET', '/stock/gaps')).toEqual([]);
    expect((await call('POST', '/shipments/BL-000001/gaps', { sku: 'BEU', found: 20 })).statusCode).toBe(404);
    // Le reliquat BEU peut maintenant repartir.
    const r = await ok('POST', '/orders/CD-000001/shipments', {});
    expect(r.order.lines.find((l: { sku: string }) => l.sku === 'BEU')).toMatchObject({ qty_preparing: '20.0000' });
  });

  it('chaque mouvement d’écart est tracé dans le journal de stock avec sa ligne de BL et son motif', async () => {
    const rows = await withContext({ brandId }, async (db) => (await db.query(
      `SELECT m.kind::text, l.code AS location, m.qty::float AS qty, m.reason FROM stock_movements m JOIN locations l ON l.id = m.location_id
       JOIN products p ON p.id = m.product_id WHERE p.sku = 'BEU' AND m.source_type = 'shipment_gap' ORDER BY m.id`)).rows);
    expect(rows.map((r) => [r.kind, r.location, r.qty])).toEqual([
      ['transfer_out', 'DEPOT', -20], ['transfer_in', 'DEPOT-ECARTS', 20],
      ['transfer_out', 'DEPOT-ECARTS', -15], ['transfer_in', 'DEPOT', 15],
      ['transfer_out', 'DEPOT-ECARTS', -2], ['transfer_in', 'DEPOT-DEFECT', 2],
      ['adjustment', 'DEPOT-ECARTS', -3]]);
    expect(rows[0].reason).toBe('Écart BL-000001 : Absent de la confirmation du dépôt');
    expect(rows.at(-1).reason).toBe('Écart BL-000001 réglé : Inventaire du 18/12 au dépôt');
  });
});

describe('conditions de paiement modifiables', () => {
  it('crée une condition : 40 % avant enlèvement, 30 % à 30 jours, 30 % à 60 jours', async () => {
    const bad = await call('POST', '/payment-terms', { code: 'X', label: 'Mauvaise', installments: [{ percent: 50, days: 0 }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('100 %');
    expect((await call('POST', '/payment-terms', { code: 'A40', label: 'Acompte 40', installments: [{ percent: 100 }] }, commercial)).statusCode).toBe(403);
    const list = await ok('POST', '/payment-terms', { code: 'a40', label: '40 % avant enlèvement, 30 % à 30 j, 30 % à 60 j', installments: [
      { percent: 40, beforeShipment: true, basis: 'invoice' }, { percent: 30, days: 30 }, { percent: 30, days: 60 }] });
    expect(list.find((t: { code: string }) => t.code === 'A40')).toMatchObject({ active: true, orders: 0, installments: [
      { percent: 40, days: 0, basis: 'order', beforeShipment: true },
      { percent: 30, days: 30, basis: 'invoice', beforeShipment: false },
      { percent: 30, days: 60, basis: 'invoice', beforeShipment: false }] });
    expect((await call('POST', '/payment-terms', { code: 'A40', label: 'Doublon', installments: [{ percent: 100 }] })).statusCode).toBe(409);
    expect((await ok('GET', '/payment-terms', undefined, other)).map((t: { code: string }) => t.code)).not.toContain('A40');
  });

  it('modifie une condition pas encore utilisée ; une condition utilisée garde ses échéances', async () => {
    await ok('PUT', '/payment-terms/A40', { installments: [{ percent: 40, beforeShipment: true }, { percent: 60, days: 45 }] });
    await ok('POST', '/orders', { customer: 'SPA', paymentTerm: 'A40', lines: [{ sku: 'GOM', qty: 1 }] });
    const res = await call('PUT', '/payment-terms/A40', { installments: [{ percent: 100 }] });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('créez une nouvelle condition');
    const list = await ok('PUT', '/payment-terms/A40', { label: '40 % à la commande, solde à 45 jours' });
    expect(list.find((t: { code: string }) => t.code === 'A40')).toMatchObject({ label: '40 % à la commande, solde à 45 jours', orders: 1 });
  });

  it('une condition retirée ne se choisit plus sur une nouvelle commande', async () => {
    await ok('PUT', '/payment-terms/A40', { active: false });
    const res = await call('POST', '/orders', { customer: 'SPA', paymentTerm: 'A40', lines: [{ sku: 'GOM', qty: 1 }] });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('retirées');
    await ok('PUT', '/payment-terms/A40', { active: true });
  });
});

describe('facture d’acompte séparée', () => {
  let order = '';
  it('facture l’acompte de 30 % : même série que les factures, TVA du client, montant = acompte exigé', async () => {
    // 37 × 12,35 = 456,95 HT ; 30 % = 137,09 HT (137,085 arrondi au centime), TVA 27,42, TTC 164,51.
    const o = await ok('POST', '/orders', { customer: 'SPA', externalRef: 'BC-55', lines: [{ sku: 'GOM', qty: 37 }] });
    order = o.number;
    expect(o.deposit).toMatchObject({ percent: 30, required: 164.51, invoiced: 0 });
    expect((await call('POST', `/orders/${order}/deposit-invoice`)).statusCode).toBe(409);   // devis pas confirmé
    await ok('POST', `/orders/${order}/confirm`);
    expect((await call('POST', `/orders/${order}/deposit-invoice`, {}, commercial)).statusCode).toBe(403);
    const inv = await ok('POST', `/orders/${order}/deposit-invoice`, {});
    expect(inv).toMatchObject({ number: 'FA-000001', kind: 'deposit', total_net: '137.09', total_tax: '27.42', total_gross: '164.51',
      balance: '164.51', order_number: order, order_ref: 'BC-55' });
    expect(inv.lines).toEqual([expect.objectContaining({ sku: null, name: `Acompte de 30 % sur la commande ${order} (votre réf. BC-55)`, amount_net: '137.09' })]);
    expect(inv.installments).toEqual([expect.objectContaining({ amount: '164.51' })]);
    const d = await ok('GET', `/orders/${order}`);
    expect(d.deposit).toMatchObject({ required: 164.51, invoiced: 164.51, blocking: true });
    expect(d.invoices).toEqual([expect.objectContaining({ number: 'FA-000001', kind: 'deposit' })]);
  });

  it('jamais plus que la commande', async () => {
    await ok('POST', `/orders/${order}/deposit-invoice`, { percent: 60 });
    const res = await call('POST', `/orders/${order}/deposit-invoice`, { percent: 20 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('dépasseraient');
  });

  it('l’acompte reçu paie la facture d’acompte et lève le blocage', async () => {
    const d = await ok('POST', `/orders/${order}/deposits`, { amount: 164.51, method: 'virement' });
    expect(d.deposit).toMatchObject({ received: 164.51, blocking: false });
    expect(d.deposits).toEqual([expect.objectContaining({ amount: '164.51', unallocated: '0.00' })]);
    expect(await ok('GET', '/invoices/FA-000001')).toMatchObject({ status: 'paid', balance: '0.00' });
  });

  it('la facture finale déduit les acomptes facturés ; l’échéance « avant enlèvement » est déjà couverte', async () => {
    await ok('POST', `/orders/${order}/ship`, {});
    const inv = await ok('POST', `/orders/${order}/invoice`);
    // Marchandise 456,95 ; acomptes déduits 137,09 + 274,17 = 411,26 ; reste 45,69 HT, TVA 9,14, TTC 54,83.
    expect(inv).toMatchObject({ number: 'FA-000003', kind: 'invoice', total_net: '45.69', total_tax: '9.14', total_gross: '54.83', balance: '54.83' });
    const deductions = inv.lines.filter((l: { amount_net: string }) => Number(l.amount_net) < 0);
    expect(deductions.map((l: { name: string; amount_net: string }) => [l.name.slice(0, 33), l.amount_net])).toEqual([
      ['Acompte déduit, facture FA-000001', '-137.09'], ['Acompte déduit, facture FA-000002', '-274.17']]);
    expect(inv.installments.map((i: { amount: string; due_on: string }) => [i.amount, i.due_on.slice(0, 10)])).toEqual([['54.83', plusDays(30)]]);
    expect((await call('POST', `/orders/${order}/deposit-invoice`, { percent: 5 })).statusCode).toBe(409);
  });

  it('sans facture d’acompte, l’ancien fonctionnement reste : acompte reçu affecté à la facture', async () => {
    const o = await ok('POST', '/orders', { customer: 'SPA', lines: [{ sku: 'GOM', qty: 10 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    await ok('POST', `/orders/${o.number}/deposits`, { amount: 44.46 });
    await ok('POST', `/orders/${o.number}/ship`, {});
    const inv = await ok('POST', `/orders/${o.number}/invoice`);
    expect(inv).toMatchObject({ total_gross: '148.20', paid: '44.46', balance: '103.74' });
    expect(inv.installments.map((i: { amount: string; due_on: string }) => [i.amount, i.due_on.slice(0, 10)])).toEqual([['44.46', today()], ['103.74', plusDays(30)]]);
  });

  it('une facture d’acompte se fait avant la première facture de marchandise', async () => {
    const o = await ok('POST', '/orders', { customer: 'EXP', lines: [{ sku: 'GOM', qty: 4 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    await ok('POST', `/orders/${o.number}/ship`, { lines: [{ sku: 'GOM', qty: 2 }] });
    await ok('POST', `/orders/${o.number}/invoice`);
    expect((await call('POST', `/orders/${o.number}/deposit-invoice`, { percent: 10 })).json().error).toContain('déjà facturée');
  });
});
