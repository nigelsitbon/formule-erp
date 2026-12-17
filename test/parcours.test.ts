import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';

// Parcours de bout en bout, données fictives : un distributeur export payé 30 % avant enlèvement,
// un BL préparé puis confirmé par le dépôt avec un écart, le reliquat reparti, deux factures,
// l'acompte déduit d'office, le solde encaissé. Plus : blocage levé avec motif, BL annulé, ligne absente du retour dépôt.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let other = '';
let commercial = '';

async function call(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  return app.inject({ method, url: path, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, t = dir) {
  const res = await call(method, path, payload, t);
  expect(res.statusCode, `${method} ${path} : ${res.body}`).toBeLessThan(300);
  return res.statusCode === 204 ? null : res.json();
}
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  for (const slug of ['parcours', 'voisine']) {
    const res = await app.inject({ method: 'POST', url: '/signup', payload: {
      brandName: slug, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' } });
    if (slug === 'parcours') dir = res.json().token; else other = res.json().token;
  }
  await ok('PUT', '/settings/members', { email: 'com@parcours.test', name: 'Com', roles: ['commercial'], password: 'motdepasse-solide' });
  commercial = (await app.inject({ method: 'POST', url: '/login', payload: { email: 'com@parcours.test', password: 'motdepasse-solide' } })).json().token;

  await ok('PUT', '/settings/brand', { company: { legalName: 'Maison Démo SAS', address: '12 rue des Lilas\n75011 Paris', siren: '123456789', vatNumber: 'FR12123456789' } });
  await ok('POST', '/parties', { code: 'DUBAI', name: 'Oasis Distribution', roles: ['distributor'], country: 'AE', channelCode: 'EXPORT', paymentTerm: 'AC30',
    billingAddress: 'PO Box 1, Dubaï', shippingAddress: 'Entrepôt Jebel Ali, Dubaï' });
  await ok('POST', '/parties', { code: 'SPA1', name: 'Spa Lumière', roles: ['customer'], country: 'FR', paymentTerm: '30J', billingAddress: '3 quai Rambaud, Lyon' });
  await ok('POST', '/products', { sku: 'SN100', name: 'Savon noir 100 ml', kind: 'finished' });
  await ok('POST', '/products', { sku: 'HA30', name: 'Huile argan 30 ml', kind: 'finished' });
  await ok('PUT', '/channel-prices', { channelCode: 'EXPORT', productSku: 'SN100', unitPrice: 7.8 });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'SN100', unitPrice: 13 });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'HA30', unitPrice: 9.5 });
  await ok('POST', '/stock/adjustments', { sku: 'SN100', locationCode: 'DEPOT', qty: 200, lotCode: 'L-1', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'HA30', locationCode: 'DEPOT', qty: 50, lotCode: 'H-1', reason: 'stock de départ' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

const stockOf = async (sku: string) => (await ok('GET', `/stock?sku=${sku}`)).reduce((s: number, r: { qty: string }) => s + Number(r.qty), 0);

describe('parcours commande → expédition → facture', () => {
  it('chaque marque a ses conditions de paiement, dont l’acompte avant enlèvement', async () => {
    const terms = await ok('GET', '/payment-terms');
    expect(terms.map((t: { code: string }) => t.code)).toEqual(['30J', '45FM', 'AC30', 'AE100', 'COMPTANT']);
    const ac30 = terms.find((t: { code: string }) => t.code === 'AC30');
    expect(ac30.installments).toEqual([
      { percent: 30, days: 0, basis: 'order', beforeShipment: true },
      { percent: 70, days: 30, basis: 'invoice', beforeShipment: false }]);
  });

  it('la commande export reprend les conditions et l’adresse de livraison du client', async () => {
    const o = await ok('POST', '/orders', { customer: 'DUBAI', externalRef: 'PO-778', lines: [{ sku: 'SN100', qty: 100 }] });
    expect(o).toMatchObject({ number: 'CD-000001', channel: 'EXPORT', payment_term: 'AC30', shipping_address: 'Entrepôt Jebel Ali, Dubaï',
      total_net: 780, total_tax: 0, total_gross: 780 });
    expect(o.deposit).toMatchObject({ percent: 30, required: 234, received: 0, missing: 234, blocking: true });
    await ok('POST', '/orders/CD-000001/confirm');
  });

  it('refuse de préparer l’envoi tant que l’acompte n’est pas reçu', async () => {
    const res = await call('POST', '/orders/CD-000001/shipments', {});
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('234.00 € attendus avant enlèvement');
  });

  it('enregistre l’acompte (compta), puis prépare le BL : le stock reste en place mais n’est plus disponible', async () => {
    expect((await call('POST', '/orders/CD-000001/deposits', { amount: 234 }, commercial)).statusCode).toBe(403);
    const o = await ok('POST', '/orders/CD-000001/deposits', { amount: 234, method: 'virement', bankRef: 'SWIFT-1' });
    expect(o.deposit).toMatchObject({ received: 234, missing: 0, blocking: false });
    const r = await ok('POST', '/orders/CD-000001/shipments', { carrier: 'DHL' });
    expect(r.shipment).toBe('BL-000001');
    expect(r.order.shipments[0]).toMatchObject({ number: 'BL-000001', status: 'to_prepare', carrier: 'DHL' });
    expect(Number(r.order.lines[0].qty_preparing)).toBe(100);
    expect(await stockOf('SN100')).toBe(200);
    // Tout est déjà sur le BL : rien d'autre à préparer, et la commande ne s'annule pas sous un BL en cours.
    expect((await call('POST', '/orders/CD-000001/shipments', {})).statusCode).toBe(409);
    expect((await call('POST', '/orders/CD-000001/cancel')).json().error).toContain('BL-000001');
  });

  it('le bon de livraison imprimable porte l’adresse de livraison et les lots', async () => {
    const bl = await ok('GET', '/shipments/BL-000001');
    expect(bl).toMatchObject({ status: 'to_prepare', customer_name: 'Oasis Distribution', shipping_address: 'Entrepôt Jebel Ali, Dubaï', order_ref: 'PO-778' });
    expect(bl.lines).toEqual([expect.objectContaining({ sku: 'SN100', lot: 'L-1', qty_requested: '100.0000', qty_shipped: null })]);
    expect((await call('GET', '/shipments/BL-000001', undefined, other)).statusCode).toBe(404);
  });

  it('le dépôt confirme 95 sur 100 : l’écart est écrit, 5 reviennent en reliquat', async () => {
    const o = await ok('POST', '/shipments/BL-000001/confirm', { lines: [{ sku: 'SN100', qty: 95, reason: 'Carton abîmé' }], tracking: '1Z999' });
    expect(o.status).toBe('in_progress');
    expect(o.shipments[0]).toMatchObject({ status: 'shipped', tracking: '1Z999' });
    expect(o.shipments[0].lines[0]).toMatchObject({ qty_requested: 100, qty_shipped: 95, gap_reason: 'Carton abîmé' });
    expect(Number(o.lines[0].qty_shipped)).toBe(95);
    expect(await stockOf('SN100')).toBe(105);
    expect((await call('POST', '/shipments/BL-000001/confirm', {})).statusCode).toBe(409);
  });

  it('facture ce qui est parti : échéances 30 % / 70 %, acompte déduit d’office', async () => {
    const inv = await ok('POST', '/orders/CD-000001/invoice');
    expect(inv).toMatchObject({ number: 'FA-000001', total_net: '741.00', total_gross: '741.00', paid: '234.00', balance: '507.00',
      customer_address: 'PO Box 1, Dubaï', order_ref: 'PO-778', shipments: ['BL-000001'] });
    expect(inv.installments.map((i: { amount: string; due_on: string }) => [Number(i.amount), i.due_on.slice(0, 10)])).toEqual([[222.3, today()], [518.7, plusDays(30)]]);
    expect(inv.payments).toEqual([expect.objectContaining({ amount: '234.00', deposit: true })]);
    expect(inv.vat).toEqual([{ rate: 0, base: 741, tax: 0 }]);
  });

  it('le reliquat repart sur un second BL, puis une seconde facture ; le solde est encaissé', async () => {
    await ok('POST', '/orders/CD-000001/shipments', {});
    const o = await ok('POST', '/shipments/BL-000002/confirm', {});
    expect(o.status).toBe('closed');
    const inv2 = await ok('POST', '/orders/CD-000001/invoice');
    expect(inv2).toMatchObject({ number: 'FA-000002', total_gross: '39.00', balance: '39.00' });
    expect(Number(inv2.paid)).toBe(0);
    const paid = await ok('POST', '/invoices/FA-000001/payments', { amount: 507, method: 'virement' });
    expect(paid).toMatchObject({ status: 'paid', balance: '0.00' });
    const d = await ok('GET', '/orders/CD-000001');
    expect(d.deposit).toMatchObject({ received: 741 });
    expect(d.deposits).toEqual([expect.objectContaining({ amount: '234.00', unallocated: '0.00' })]);
  });

  it('une ligne absente de la confirmation du dépôt compte zéro, jamais ignorée en silence', async () => {
    await ok('POST', '/orders', { customer: 'SPA1', lines: [{ sku: 'SN100', qty: 6 }, { sku: 'HA30', qty: 4 }] });
    await ok('POST', '/orders/CD-000002/confirm');
    await ok('POST', '/orders/CD-000002/shipments', {});
    const o = await ok('POST', '/shipments/BL-000003/confirm', { lines: [{ sku: 'SN100', qty: 6 }] });
    const ha = o.shipments[0].lines.find((l: { sku: string }) => l.sku === 'HA30');
    expect(ha).toMatchObject({ qty_requested: 4, qty_shipped: 0, gap_reason: 'Absent de la confirmation du dépôt' });
    expect(o.status).toBe('in_progress');
    expect(o.lines.find((l: { sku: string }) => l.sku === 'HA30')).toMatchObject({ qty_shipped: '0.0000' });
    const inv = await ok('POST', '/orders/CD-000002/invoice');
    expect(inv).toMatchObject({ total_net: '78.00', total_tax: '15.60', total_gross: '93.60' });
    expect(inv.installments).toHaveLength(1);
    expect(inv.due_on.slice(0, 10)).toBe(plusDays(30));
  });

  it('un BL pas encore parti s’annule, le stock reste réservé pour la commande', async () => {
    await ok('POST', '/orders/CD-000002/shipments', {});
    const o = await ok('POST', '/shipments/BL-000004/cancel');
    expect(o.shipments.find((s: { number: string }) => s.number === 'BL-000004').status).toBe('cancelled');
    expect(Number(o.lines.find((l: { sku: string }) => l.sku === 'HA30').qty_reserved)).toBe(4);
    expect(Number(o.lines.find((l: { sku: string }) => l.sku === 'HA30').qty_preparing)).toBe(0);
    expect((await call('POST', '/orders/CD-000002/invoice')).statusCode).toBe(409);
  });

  it('la direction lève le blocage d’acompte avec un motif ; le commercial ne peut pas', async () => {
    await ok('POST', '/orders', { customer: 'SPA1', paymentTerm: 'AE100', lines: [{ sku: 'SN100', qty: 10 }] });
    await ok('POST', '/orders/CD-000003/confirm');
    expect((await call('POST', '/orders/CD-000003/shipments', {})).statusCode).toBe(409);
    expect((await call('POST', '/orders/CD-000003/deposit-waiver', { reason: 'Virement annoncé' }, commercial)).statusCode).toBe(403);
    expect((await call('POST', '/orders/CD-000003/deposit-waiver', { reason: '' })).statusCode).toBe(400);
    const o = await ok('POST', '/orders/CD-000003/deposit-waiver', { reason: 'Virement annoncé par le client' });
    expect(o.deposit).toMatchObject({ blocking: false, waived: { reason: 'Virement annoncé par le client' } });
    await ok('POST', '/orders/CD-000003/shipments', {});
  });

  it('la marque voisine ne voit ni commandes, ni BL, ni acomptes', async () => {
    expect(await ok('GET', '/orders', undefined, other)).toEqual([]);
    expect((await call('GET', '/orders/CD-000001', undefined, other)).statusCode).toBe(404);
    expect((await ok('GET', '/payment-terms', undefined, other))).toHaveLength(5);
  });
});
