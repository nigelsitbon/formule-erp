import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool } from '../src/db/pool.js';
import { leroy } from '../src/logistics/adapters/leroy.js';
import { decodeFile } from '../src/logistics/format.js';

// Traducteur Le Roy, sur des fichiers au format exact des vrais SABPRP / SABEX (structure relevée le 19/12/2026),
// avec des données fictives : aucun vrai client ni vraie adresse dans le dépôt de code.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';

type Method = 'GET' | 'POST' | 'PUT';
async function ok(method: Method, p: string, payload?: object) {
  const res = await app.inject({ method, url: p, payload, headers: { authorization: `Bearer ${dir}` } });
  expect(res.statusCode, `${method} ${p} : ${res.body}`).toBeLessThan(300);
  return res.body ? res.json() : null;
}
async function stockAt(sku: string) {
  const rows: { location: string; lot: string | null; qty: string }[] = await ok('GET', `/stock?sku=${sku}`);
  return Object.fromEntries(rows.map((r) => [`${r.location}/${r.lot ?? '-'}`, Number(r.qty)]));
}
const latin1 = (s: string) => Uint8Array.from([...s].map((ch) => ch.charCodeAt(0)));

const PRP_HEAD = 'Commande;Ligne;Reference client;Ref Lot;Qte préparée;Date';
const EX_HEAD = 'Commande;Code GTF;Code client;Nom client;Adresse 1;Adresse 2;CP;Ville;Poids;Date expédition;Code transporteur;montant contre remboursement';

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  const res = await app.inject({ method: 'POST', url: '/signup', payload: {
    brandName: 'leroy', slug: 'leroy-test', name: 'Dir', email: 'dir@leroy.test', password: 'motdepasse-solide' } });
  dir = res.json().token;
  await ok('POST', '/parties', { code: 'SPA', name: 'Spa fictif', roles: ['customer'], country: 'FR' });
  for (const [sku, lotTracked] of [['AR000001', true], ['AR000002', true], ['AR0000003', false]] as const) {
    await ok('POST', '/products', { sku, name: `Article fictif ${sku}`, kind: 'finished', lotTracked });
    await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: sku, unitPrice: 10 });
  }
  await ok('POST', '/stock/adjustments', { sku: 'AR000001', locationCode: 'DEPOT', qty: 20, lotCode: '26.0175', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'AR000001', locationCode: 'DEPOT', qty: 100, lotCode: '26.0402', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'AR000001', locationCode: 'DEPOT', qty: 50, lotCode: 'X4614', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'AR000002', locationCode: 'DEPOT', qty: 40, lotCode: 'SW327C', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'AR0000003', locationCode: 'DEPOT', qty: 30, reason: 'stock de départ' });
  await ok('PUT', '/logistics/connectors/DEPOT', { adapter: 'leroy', transport: 'manual', lotPolicy: 'depot' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('lecture des fichiers Le Roy', () => {
  it('SABPRP : en-tête sauté, une ligne-rang sur plusieurs lots, lot « . » ou vide = sans lot', () => {
    const p = leroy.readFile('SABPRP900.csv', [PRP_HEAD,
      'EX1;1-001;AR000001;26.0175;24;20261215', 'EX1;1-001;AR000001;26.0402;6;20261215',
      'EX1;2-001;AR0000003;.;4;20261215', 'EX1;3-001;AR000002;;2;20261215', 'EX2;1-001;AR000002;SW327C;1;20261216', ''].join('\n'));
    expect(p.errors).toEqual([]);
    expect(p.items.map((i) => i.key)).toEqual(['EX1', 'EX2']);
    const ex1 = p.items[0]!.data as { preparedOn: string; lines: { lineRef: string; lot: string | null; qty: number }[] };
    expect(ex1.preparedOn).toBe('2026-12-15');
    expect(ex1.lines.map((l) => [l.lineRef, l.lot, l.qty])).toEqual([['1-001', '26.0175', 24], ['1-001', '26.0402', 6], ['2-001', null, 4], ['3-001', null, 2]]);
  });

  it('SABEX en Latin-1 : un envoi par BL, plusieurs transporteurs, messagerie sans n° de suivi, contre-remboursement', () => {
    const raw = latin1([EX_HEAD,
      'EX1;6C21159576215;COLCVPCFR01;Client Fictif Dupré;1 rue Fictive;;75001;PARIS;0,495;20260805;5102;0',
      'EX2;EX2;SCHC75FIC01;INSTITUT FICTIF;2 place Fictive;;69001;LYON;55,625;20260806;8511;1611,18', ''].join('\r\n'));
    const p = leroy.readFile('SABEX07082026180241.csv', decodeFile(raw));
    expect(p.errors).toEqual([]);
    expect(p.items.map((i) => i.data)).toEqual([
      [{ shipment: 'EX1', carrier: '5102', tracking: '6C21159576215', shippedOn: '2026-08-05', weightKg: 0.495, codAmount: null }],
      [{ shipment: 'EX2', carrier: '8511', tracking: null, shippedOn: '2026-08-06', weightKg: 55.625, codAmount: 1611.18 }]]);
  });

  it('une ligne illisible bloque son BL seulement ; un fichier inconnu est refusé', () => {
    const p = leroy.readFile('SABPRP901.csv', [PRP_HEAD, 'EX1;1-001;AR000001;L1;douze;20261215', 'EX2;1-001;AR000001;L1;3;20261215'].join('\n'));
    expect(p.items.map((i) => i.key)).toEqual(['EX2']);
    expect(p.errors[0]!.detail).toMatch(/EX1.*quantité illisible/);
    expect(() => leroy.readFile('EX26013733.csv', '')).toThrow(/non reconnu/);
  });
});

describe('le dépôt choisit le lot (Le Roy)', () => {
  it('le stock sort des lots réellement partis, la ligne absente part en écart, les lots partis restent tracés', async () => {
    const o = await ok('POST', '/orders', { customer: 'SPA', lines: [{ sku: 'AR000001', qty: 30 }, { sku: 'AR000002', qty: 10 }, { sku: 'AR0000003', qty: 5 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    const { shipment } = await ok('POST', `/orders/${o.number}/shipments`, {});
    // L'ordre réserve AR000001 : 20 du lot 26.0175 (1-001) et 10 du lot 26.0402 (1-002).
    await ok('POST', '/logistics/connectors/DEPOT/push');
    // Le Roy sert 1-001 avec deux lots qu'il a choisis, 1-002 avec le lot prévu, AR0000003 sans lot, et oublie AR000002.
    const r = await ok('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABPRP321.csv', content: [PRP_HEAD,
      `${shipment};1-001;AR000001;X4614;15;20261215`, `${shipment};1-001;AR000001;26.0175;5;20261215`,
      `${shipment};1-002;AR000001;26.0402;10;20261215`, `${shipment};3-001;AR0000003;.;5;20261215`].join('\n') });
    expect(r.status).toBe('discrepancy');
    expect(r.items[0].detail).toMatch(/AR000002 lot SW327C 0\/10 \(Absent de la confirmation du dépôt\)/);
    expect(await stockAt('AR000001')).toEqual({ 'DEPOT/26.0175': 15, 'DEPOT/26.0402': 90, 'DEPOT/X4614': 35 });
    expect(await stockAt('AR0000003')).toEqual({ 'DEPOT/-': 25 });
    expect(await stockAt('AR000002')).toEqual({ 'DEPOT/SW327C': 30, 'DEPOT-ECARTS/SW327C': 10 });
    const bl = await ok('GET', `/shipments/${shipment}`);
    const l1 = bl.lines.find((l: { lot: string }) => l.lot === '26.0175');
    expect(l1.lots_shipped.map((x: { lot: string; qty: string }) => [x.lot, Number(x.qty)])).toEqual([['X4614', 15], ['26.0175', 5]]);
    expect(bl.status).toBe('shipped');
    expect(bl.shipped_on.slice(0, 10)).toBe('2026-12-15');
  });

  it('un lot inconnu de l’ERP ne bloque pas l’expédition : sortie sur le lot réservé, écart signalé', async () => {
    const o = await ok('POST', '/orders', { customer: 'SPA', lines: [{ sku: 'AR000002', qty: 4 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    const { shipment } = await ok('POST', `/orders/${o.number}/shipments`, {});
    await ok('POST', '/logistics/connectors/DEPOT/push');
    const r = await ok('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABPRP322.csv', content: [PRP_HEAD,
      `${shipment};1-001;AR000002;ZZ999;4;20261216`].join('\n') });
    expect(r.status).toBe('discrepancy');
    expect(r.items[0].detail).toMatch(/Lot ZZ999 inconnu de l'ERP : sorti sur le lot réservé/);
    expect(await stockAt('AR000002')).toEqual({ 'DEPOT/SW327C': 26, 'DEPOT-ECARTS/SW327C': 10 });
  });

  it('plus que demandé sur une ligne-rang : refusé, rien ne bouge', async () => {
    const o = await ok('POST', '/orders', { customer: 'SPA', lines: [{ sku: 'AR0000003', qty: 2 }] });
    await ok('POST', `/orders/${o.number}/confirm`);
    const { shipment } = await ok('POST', `/orders/${o.number}/shipments`, {});
    await ok('POST', '/logistics/connectors/DEPOT/push');
    const r = await ok('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABPRP323.csv', content: [PRP_HEAD,
      `${shipment};1-001;AR0000003;.;2;20261216`, `${shipment};1-001;AR0000003;.;1;20261216`].join('\n') });
    expect(r.status).toBe('error');
    expect(r.items[0].detail).toMatch(/3 préparé pour 2 demandé/);
    expect((await ok('GET', `/shipments/${shipment}`)).status).toBe('to_prepare');
  });

  it('SABEX : envoi enregistré avec poids et contre-remboursement, messagerie sans suivi', async () => {
    const r = await ok('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABEX06082026210322.csv', content: [EX_HEAD,
      'BL-000001;BL-000001;SCHC75FIC01;INSTITUT FICTIF;2 place Fictive;;69001;LYON;18,39;20261215;8511;670,08'].join('\r\n') });
    expect(r.status).toBe('processed');
    expect(r.items[0].detail).toBe('1 envoi(s) sur BL-000001, sans n° de suivi (messagerie), contre-remboursement 670.08 €');
    const bl = await ok('GET', '/shipments/BL-000001');
    expect(bl.parcels).toEqual([{ carrier: '8511', tracking: null, weight_kg: '18.390', cod_amount: '670.08' }]);
  });
});
