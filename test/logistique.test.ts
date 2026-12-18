import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool, withContext } from '../src/db/pool.js';
import { bcFtp } from '../src/logistics/adapters/bc-ftp.js';
import { runDueConnectors } from '../src/logistics/engine.js';

// Logisticien générique : connecteur par dépôt, format commun + traducteur (exemple : fichiers type BC EX / SABPRP / SABEXP),
// rapprochement de stock. Données fictives.
const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123' });
let dir = '';
let other = '';
let brandId = '';
const root = mkdtempSync(path.join(tmpdir(), 'formule-logisticien-'));
const dirs = { outDir: path.join(root, 'aller'), inDir: path.join(root, 'retour'), archiveDir: path.join(root, 'archive') };

type Method = 'GET' | 'POST' | 'PUT';
async function call(method: Method, p: string, payload?: object, t = dir) {
  return app.inject({ method, url: p, payload, headers: { authorization: `Bearer ${t}` } });
}
async function ok(method: Method, p: string, payload?: object, t = dir) {
  const res = await call(method, p, payload, t);
  expect(res.statusCode, `${method} ${p} : ${res.body}`).toBeLessThan(300);
  return res.headers['content-type']?.toString().includes('json') ? res.json() : res.body;
}
async function stockAt(sku: string) {
  const rows: { location: string; lot: string | null; qty: string }[] = await ok('GET', `/stock?sku=${sku}`);
  const by: Record<string, number> = {};
  for (const r of rows) by[`${r.location}/${r.lot ?? '-'}`] = Number(r.qty);
  return by;
}
const drop = (name: string, content: string) => writeFileSync(path.join(dirs.inDir, name), content);
async function shipmentFor(customer: string, lines: { sku: string; qty: number }[], location = 'DEPOT') {
  const o = await ok('POST', '/orders', { customer, location, lines });
  await ok('POST', `/orders/${o.number}/confirm`);
  const s = await ok('POST', `/orders/${o.number}/shipments`, {});
  return { order: o.number as string, shipment: s.shipment as string };
}

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  for (const slug of ['logi', 'logi-voisine']) {
    const res = await app.inject({ method: 'POST', url: '/signup', payload: {
      brandName: slug, slug, name: 'Dir', email: `dir@${slug}.test`, password: 'motdepasse-solide' } });
    if (slug === 'logi') { dir = res.json().token; brandId = res.json().brandId; } else other = res.json().token;
  }
  await ok('POST', '/parties', { code: 'SPA', name: 'Spa fictif', roles: ['customer'], country: 'FR', shippingAddress: '1 rue Fictive; 69000 Lyon' });
  await ok('POST', '/products', { sku: 'GOM', name: 'Gommage fictif 200 ml', kind: 'finished', ean: '3700000000017' });
  await ok('POST', '/products', { sku: 'BEU', name: 'Beurre fictif 150 ml', kind: 'finished' });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'GOM', unitPrice: 12 });
  await ok('PUT', '/channel-prices', { channelCode: 'FRANCE', productSku: 'BEU', unitPrice: 9 });
  // GOM : deux lots, une ligne de 30 en prendra sur les deux (jamais regroupés dans le fichier).
  await ok('POST', '/stock/adjustments', { sku: 'GOM', locationCode: 'DEPOT', qty: 20, lotCode: 'G1', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'GOM', locationCode: 'DEPOT', qty: 100, lotCode: 'G2', reason: 'stock de départ' });
  await ok('POST', '/stock/adjustments', { sku: 'BEU', locationCode: 'DEPOT', qty: 50, lotCode: 'B1', reason: 'stock de départ' });
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('traducteur d’exemple (fichiers type BC)', () => {
  it('écrit une ligne par lot avec sa ligne-rang, sans casser le séparateur', () => {
    const f = bcFtp.writePrepOrder({ shipment: 'BL-000009', order: 'CD-1', customerRef: null, createdOn: '2026-12-18', requestedOn: null,
      shipTo: { code: 'C;1', name: 'Nom; piégé', address: 'ligne 1\nligne 2', country: 'FR' },
      lines: [{ lineRef: '1-001', code: 'X', sku: 'X', name: 'x', qty: 2, lot: 'L1', expiresOn: null },
        { lineRef: '1-002', code: 'X', sku: 'X', name: 'x', qty: 3, lot: 'L2', expiresOn: null }] });
    expect(f.fileName).toBe('EX_BL-000009.csv');
    const rows = f.content.trim().split('\r\n').map((r) => r.split(';'));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.length === 13)).toBe(true);
    expect(rows.map((r) => [r[11], r[12], r[10]])).toEqual([['1-001', 'L1', '2'], ['1-002', 'L2', '3']]);
  });

  it('une ligne illisible bloque tout le BL concerné, pas les autres', () => {
    const p = bcFtp.readFile('SABPRP_1.csv', 'BL-1;2026-12-18;X;L1;2;1-001\nBL-1;2026-12-18;X;L2;trois;1-002\nBL-2;2026-12-18;Y;;4;1-001\n');
    expect(p.items.map((i) => i.key)).toEqual(['BL-2']);
    expect(p.errors[0]!.detail).toMatch(/BL-1.*quantité illisible/);
  });

  it('un état de stock ne s’applique qu’entier', () => {
    expect(bcFtp.readFile('SABSTK_1.csv', '2026-12-18;X;L1;2\n2026-12-18;Y;;abc\n').items).toHaveLength(0);
    expect(() => bcFtp.readFile('AUTRE.csv', 'x')).toThrow(/non reconnu/);
  });
});

describe('connecteur par dépôt (transport dossier)', () => {
  it('se règle avec le droit paramètres ; le mot de passe n’est jamais en base', async () => {
    expect((await call('PUT', '/logistics/connectors/DEPOT', { adapter: 'bc-ftp', transport: 'folder', settings: {} })).statusCode).toBe(400);
    expect((await call('PUT', '/logistics/connectors/DEPOT', { adapter: 'bc-ftp', transport: 'sftp', settings: { host: 'h', password: 'x' } })).statusCode).toBe(400);
    expect((await call('PUT', '/logistics/connectors/DEPOT', { adapter: 'inconnu', transport: 'manual' })).statusCode).toBe(400);
    await ok('PUT', '/logistics/connectors/DEPOT', { adapter: 'bc-ftp', transport: 'folder', settings: dirs, everyMinutes: 60 });
    await ok('PUT', '/logistics/connectors/DEPOT/item-codes', { codes: [{ sku: 'BEU', code: 'LR-BEU-150' }] });
    const list = await ok('GET', '/logistics/connectors');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ location: 'DEPOT', adapter: 'bc-ftp', transport: 'folder' });
  });

  it('envoie le BL au dépôt : un fichier, une ligne par lot, le code article du logisticien', async () => {
    const { shipment } = await shipmentFor('SPA', [{ sku: 'GOM', qty: 30 }, { sku: 'BEU', qty: 10 }]);
    const run = await ok('POST', '/logistics/connectors/DEPOT/run');
    expect(run.sent).toEqual([`EX_${shipment}.csv`]);
    const rows = readFileSync(path.join(dirs.outDir, `EX_${shipment}.csv`), 'utf8').trim().split('\r\n').map((r) => r.split(';'));
    expect(rows.map((r) => [r[9], r[10], r[11], r[12]])).toEqual([
      ['GOM', '20', '1-001', 'G1'], ['GOM', '10', '1-002', 'G2'], ['LR-BEU-150', '10', '2-001', 'B1']]);
    // Un second passage ne renvoie rien.
    expect((await ok('POST', '/logistics/connectors/DEPOT/run')).sent).toEqual([]);
  });

  it('compte rendu : une ligne absente compte zéro parti et part en écarts à vérifier', async () => {
    // Le dépôt confirme les deux lots de GOM mais oublie BEU.
    drop('SABPRP_20261218_01.csv', 'BL-000001;18/12/2026;GOM;G1;20;1-001\nBL-000001;18/12/2026;3700000000017;G2;10;1-002\n');
    const run = await ok('POST', '/logistics/connectors/DEPOT/run');
    expect(run.received).toEqual([{ file: 'SABPRP_20261218_01.csv', status: 'discrepancy' }]);
    expect(readdirSync(dirs.inDir)).toEqual([]);
    expect(readdirSync(dirs.archiveDir)).toHaveLength(1);
    const bl = await ok('GET', '/shipments/BL-000001');
    expect(bl.status).toBe('shipped');
    expect(bl.shipped_on.slice(0, 10)).toBe('2026-12-18');
    expect(bl.lines.find((l: { sku: string }) => l.sku === 'BEU')).toMatchObject({ qty_shipped: '0.0000', gap_reason: 'Absent de la confirmation du dépôt' });
    expect(await stockAt('BEU')).toEqual({ 'DEPOT/B1': 40, 'DEPOT-ECARTS/B1': 10 });
    expect(await stockAt('GOM')).toEqual({ 'DEPOT/G2': 90 });
    const msgs = await ok('GET', '/logistics/messages?status=discrepancy');
    expect(msgs[0].detail).toBeNull();
    const detail = await ok('GET', `/logistics/messages/${msgs[0].id}`);
    expect(detail.items[0]).toMatchObject({ key: 'BL-000001', status: 'discrepancy' });
    expect(detail.items[0].detail).toMatch(/BEU lot B1 0\/10/);
  });

  it('même fichier relu : rien n’est refait ; même nom avec un autre contenu : refusé', async () => {
    const again = await call('POST', '/logistics/connectors/DEPOT/files', {
      fileName: 'SABPRP_20261218_01.csv', content: 'BL-000001;18/12/2026;GOM;G1;20;1-001\nBL-000001;18/12/2026;3700000000017;G2;10;1-002\n' });
    expect(again.statusCode).toBe(200);
    expect(again.json().replay).toBe(true);
    expect(await stockAt('GOM')).toEqual({ 'DEPOT/G2': 90 });
    const changed = await call('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABPRP_20261218_01.csv', content: 'BL-000001;;GOM;G1;1;1-001\n' });
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toMatch(/autre contenu/);
  });

  it('un mauvais lot ou un BL inconnu reste en erreur, visible, et se classe avec un motif', async () => {
    const { shipment } = await shipmentFor('SPA', [{ sku: 'GOM', qty: 5 }]);
    await ok('POST', '/logistics/connectors/DEPOT/run');
    drop('SABPRP_20261218_02.csv', `${shipment};2026-12-18;GOM;G9;5;1-001\nBL-999999;2026-12-18;GOM;G2;1;1-001\n`);
    const run = await ok('POST', '/logistics/connectors/DEPOT/run');
    expect(run.received[0].status).toBe('error');
    const m = (await ok('GET', '/logistics/messages?status=error'))[0];
    const d = await ok('GET', `/logistics/messages/${m.id}`);
    expect(d.items.map((i: { key: string; detail: string }) => [i.key, i.detail])).toEqual([
      [shipment, expect.stringMatching(/lot G9 préparé au lieu du lot G2/)],
      ['BL-999999', expect.stringMatching(/Bon de livraison inconnu/)]]);
    expect((await ok('GET', `/shipments/${shipment}`)).status).toBe('to_prepare');
    // Rejouer ne change rien tant que la cause est là ; le compteur d'essais monte.
    const retry = await ok('POST', `/logistics/messages/${m.id}/retry`);
    expect(retry.items[0].attempts).toBe(2);
    expect((await call('POST', `/logistics/messages/${m.id}/items/BL-999999/dismiss`, { note: '' })).statusCode).toBe(400);
    await ok('POST', `/logistics/messages/${m.id}/items/BL-999999/dismiss`, { note: 'BL d’une autre marque, signalé au dépôt' });
    await ok('POST', `/logistics/messages/${m.id}/items/${shipment}/dismiss`, { note: 'Le dépôt renvoie un compte rendu corrigé' });
    expect((await ok('GET', `/logistics/messages/${m.id}`)).status).toBe('processed');
    // Le compte rendu corrigé arrive sous un autre nom.
    drop('SABPRP_20261218_03.csv', `${shipment};2026-12-18;GOM;G2;5;1-001\n`);
    expect((await ok('POST', '/logistics/connectors/DEPOT/run')).received[0].status).toBe('processed');
    expect((await ok('GET', `/shipments/${shipment}`)).status).toBe('shipped');
  });

  it('suivi transporteur : plusieurs colis sur un BL', async () => {
    drop('SABEXP_DHL_20261218.csv', 'BL-000001;DHL;JD0001;2026-12-18\nBL-000001;DHL;JD0002;2026-12-18\n');
    expect((await ok('POST', '/logistics/connectors/DEPOT/run')).received[0].status).toBe('processed');
    const bl = await ok('GET', '/shipments/BL-000001');
    expect(bl).toMatchObject({ carrier: 'DHL', tracking: 'JD0001' });
    const n = (await getPool().query(`SELECT set_config('app.brand_id', brand_id::text, false), COUNT(*) OVER () AS n FROM shipment_parcels LIMIT 1`)).rows;
    expect(n).toHaveLength(0);   // sans contexte de marque, rien n'est visible
  });
});

describe('rapprochement de stock', () => {
  it('compare par article et par lot, compte les écarts à vérifier, signale les codes inconnus', async () => {
    // ERP : GOM G2 = 85 (90 − 5), BEU B1 = 40 + 10 à vérifier = 50 chez le dépôt.
    drop('SABSTK_20261218.csv', '2026-12-18;GOM;G2;83\n2026-12-18;LR-BEU-150;B1;50\n2026-12-18;INCONNU;Z1;4\n');
    const run = await ok('POST', '/logistics/connectors/DEPOT/run');
    expect(run.received[0].status).toBe('discrepancy');
    const counts = await ok('GET', '/stock/counts');
    expect(counts[0]).toMatchObject({ number: 'RS-000001', location: 'DEPOT', lines: 3, gaps: 2, open_gaps: 2 });
    const c = await ok('GET', '/stock/counts/RS-000001');
    const by = Object.fromEntries(c.lines.map((l: { sku: string | null; external_code: string; gap: number }) => [l.sku ?? l.external_code, l]));
    expect(by.GOM).toMatchObject({ lot: 'G2', qty_depot: 83, qty_erp: 85, gap: -2 });
    expect(by.BEU).toMatchObject({ qty_depot: 50, qty_erp: 50, gap: 0 });
    expect(by.INCONNU).toMatchObject({ qty_depot: 4, qty_erp: 0, sku: null });
  });

  it('chaque écart se règle : aligner l’ERP (mouvement tracé) ou garder l’ERP (motif obligatoire)', async () => {
    const c = await ok('GET', '/stock/counts/RS-000001');
    const gom = c.lines.find((l: { sku: string }) => l.sku === 'GOM');
    const unknown = c.lines.find((l: { sku: string | null }) => !l.sku);
    const beu = c.lines.find((l: { sku: string }) => l.sku === 'BEU');
    expect((await call('POST', `/stock/counts/RS-000001/lines/${unknown.id}/resolve`, { action: 'align' })).statusCode).toBe(409);
    expect((await call('POST', `/stock/counts/RS-000001/lines/${unknown.id}/resolve`, { action: 'keep' })).statusCode).toBe(400);
    expect((await call('POST', `/stock/counts/RS-000001/lines/${beu.id}/resolve`, { action: 'align' })).statusCode).toBe(409);
    await ok('POST', `/stock/counts/RS-000001/lines/${unknown.id}/resolve`, { action: 'keep', note: 'Article d’une autre marque chez le dépôt' });
    await ok('POST', `/stock/counts/RS-000001/lines/${gom.id}/resolve`, { action: 'align', note: 'Casse confirmée par le dépôt' });
    expect((await call('POST', `/stock/counts/RS-000001/lines/${gom.id}/resolve`, { action: 'align' })).statusCode).toBe(409);
    expect(await stockAt('GOM')).toEqual({ 'DEPOT/G2': 83 });
    expect((await ok('GET', '/stock/counts'))[0].open_gaps).toBe(0);
  });
});

describe('transport manuel et planificateur', () => {
  it('en manuel, le fichier aller se télécharge (et passe « envoyé »), le retour se dépose à l’écran', async () => {
    await ok('POST', '/locations', { code: 'DEP2', name: 'Second dépôt fictif', kind: 'warehouse' });
    await ok('PUT', '/logistics/connectors/DEP2', { adapter: 'bc-ftp', transport: 'manual' });
    await ok('POST', '/stock/adjustments', { sku: 'BEU', locationCode: 'DEP2', qty: 8, lotCode: 'B2', reason: 'stock de départ' });
    const { shipment } = await shipmentFor('SPA', [{ sku: 'BEU', qty: 8 }], 'DEP2');
    // Rien ne part tout seul : le fichier attend d'être téléchargé.
    expect((await ok('POST', '/logistics/connectors/DEP2/run')).sent).toEqual([]);
    const waiting = (await ok('GET', '/logistics/messages?location=DEP2&status=queued'))[0];
    expect(waiting).toMatchObject({ direction: 'out', file_name: `EX_${shipment}.csv`, detail: 'À télécharger et transmettre au dépôt' });
    const file = await call('GET', `/logistics/messages/${waiting.id}/file`);
    expect(file.headers['content-disposition']).toContain(`EX_${shipment}.csv`);
    expect(file.body).toContain(';BEU;8;1-001;B2');
    expect((await ok('GET', '/logistics/messages?location=DEP2&status=queued'))).toEqual([]);
    // Un BL de DEP2 ne peut pas être confirmé par un fichier du DEPOT.
    const wrong = await ok('POST', '/logistics/connectors/DEPOT/files', { fileName: 'SABPRP_X.csv', content: `${shipment};2026-12-18;BEU;B2;8;1-001\n` });
    expect(wrong.items[0].detail).toMatch(/pas été envoyé à ce dépôt/);
    const res = await ok('POST', '/logistics/connectors/DEP2/files', { fileName: 'SABPRP_X.csv', content: `${shipment};2026-12-18;BEU;B2;8;1-001\n` });
    expect(res.status).toBe('processed');
    expect((await call('POST', '/logistics/connectors/DEP2/files', { fileName: '../evil.csv', content: 'x' })).statusCode).toBe(400);
    expect(await ok('POST', '/logistics/connectors/DEP2/files', { fileName: 'SABPRP_VIDE.csv', content: '\r\n' })).toMatchObject({ status: 'error', detail: 'Fichier vide' });
    expect(await ok('POST', '/logistics/connectors/DEP2/files', { fileName: 'BIZARRE.csv', content: 'x' })).toMatchObject({ status: 'error', detail: expect.stringMatching(/non reconnu/) });
  });

  it('le planificateur ne lance que les connecteurs automatiques dont l’heure est venue, marque par marque', async () => {
    drop('SABEXP_UPS_20261218.csv', 'BL-000001;UPS;1Z0001;2026-12-18\n');
    expect(await runDueConnectors()).toEqual([]);   // passé il y a moins d'une heure ; DEP2 est manuel
    await getPool().query(`UPDATE warehouse_connectors SET last_run_at = now() - interval '2 hours'`);   // sans contexte : aucune ligne touchée
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query(`SELECT set_config('app.scheduler', 'on', false)`);
    expect((await c.query('SELECT COUNT(*)::int AS n FROM warehouse_connectors')).rows[0].n).toBe(2);
    await expect(c.query(`UPDATE warehouse_connectors SET last_run_at = NULL`)).resolves.toMatchObject({ rowCount: 0 });   // lecture seule
    await c.end();
    expect(await runDueConnectors()).toEqual([]);
    await withContext({ brandId }, (db) => db.query(`UPDATE warehouse_connectors SET last_run_at = now() - interval '2 hours'`));
    const runs = await runDueConnectors();
    expect(runs).toHaveLength(1);   // DEPOT seulement : DEP2 est manuel
    expect(runs[0]).toMatchObject({ brand_id: brandId, errors: [], received: [{ file: 'SABEXP_UPS_20261218.csv', status: 'processed' }] });
    expect(await runDueConnectors()).toEqual([]);   // il vient de passer
  });

  it('une autre marque ne voit ni les connecteurs, ni les fichiers, ni les rapprochements', async () => {
    expect(await ok('GET', '/logistics/connectors', undefined, other)).toEqual([]);
    expect(await ok('GET', '/logistics/messages', undefined, other)).toEqual([]);
    expect(await ok('GET', '/stock/counts', undefined, other)).toEqual([]);
    expect((await call('GET', '/stock/counts/RS-000001', undefined, other)).statusCode).toBe(404);
  });
});
