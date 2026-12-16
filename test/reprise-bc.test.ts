import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool, withContext } from '../src/db/pool.js';
import { clean, eanValid, kindOf, volumesInName } from '../src/migration/bc/clean.js';
import { loadClean, STOCK_LOCATION } from '../src/migration/bc/load.js';
import { markdownReport, workbook } from '../src/migration/bc/report.js';
import { readBcMirror } from '../src/migration/bc/source.js';
import { readXlsx } from '../src/import/xlsx.js';
import type { RawDataset, RawItem } from '../src/migration/bc/types.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';

// Un petit BC fictif mais fidèle aux pièges réels : coffret sur deux niveaux, EAN du produit saisi sur son étiquette,
// vrac en litres, article bloqué avec stock, article dormant, compte de test, code client = code fournisseur.
const item = (number: string, name: string, category: string, over: Partial<RawItem> = {}): RawItem => ({
  number, name, category, uom: 'UNITE', type: 'Inventory', blocked: false, gtin: '', inventory: 0, unitPrice: 0, unitCost: 0,
  lastMove: '2026-11-30', attributes: {}, ...over,
});
const EAN_EDP = '3700448601063';
export const RAW: RawDataset = {
  extractedAt: '2026-12-15',
  items: [
    item('AR000415', 'COFFRET EDP 50ML+VAPO AYURVEDIQUE', 'PF COFFRET CORPS', { gtin: '3700448612342', inventory: 120, unitCost: 9.5, unitPrice: 39, attributes: { Senteur: 'AYURVEDIQUE - Ambre Vanille Patchouli', Vente: 'Oui' } }),
    item('AR003993', 'EDP 50ML AYURVEDIQUE', 'PF CORPS EDP', { gtin: EAN_EDP, inventory: 800, unitCost: 4.2, attributes: { Senteur: 'AYURVEDIQUE - Ambre Vanille Patchouli', Contenance: '50', Dangereux: 'Oui' } }),
    item('AR000062', 'ETIQUETTE EDP 50ML AYURVEDIQUE', 'MP ETIQ', { gtin: EAN_EDP, inventory: 4345 }),
    item('AR000703', 'EDP AYURVEDIQUE VAPO SAC 10ML', 'PF CORPS EDP', { inventory: 50, unitCost: 1.1 }),
    item('AR000284', 'BOITE COFFRET ATOMISEUR', 'MP BOITES/TROUSSES', { inventory: 900 }),
    item('AR000884', 'FOURREAU COFFRET EDP+ATOMISEUR AYURVEDIQUE', 'MP FOURREAU', { inventory: 700 }),
    item('AR0004481', 'JUS PARFUM AYURVEDIQUE', 'MP VRAC', { uom: 'L', inventory: 12.5 }),
    item('AR002344', 'POMPE VAPO 10ML BOUCHON OR', 'MP BOUCHON', { inventory: 2000 }),
    item('AR002630', 'VAPORISATEUR DE SAC 10ML OR 12.5X1.5', 'PF CORPS EDP', { inventory: 300, unitCost: 0.8 }),
    item('AR000368', 'CARAMEL A EPILER 2KG', 'PF CORPS CARAMEL', { uom: 'KG', inventory: -4, unitCost: 0 }),
    item('AR001111', 'ANCIEN LAIT 200ML', 'PF CORPS LAIT', { lastMove: '2023-05-02' }),
    item('AR001112', 'LAIT DORMANT 200ML', 'PF CORPS LAIT', { lastMove: '2023-05-02', inventory: 37, unitCost: 2 }),
    item('AR001113', 'BAUME BLOQUE 100ML', 'PF CORPS BEURRE', { blocked: true, inventory: 10, unitCost: 3 }),
    item('AR0004518', 'PRODUITS', '', { uom: 'PIECE' }),
    item('AR0005174', 'PEIGNOIR BEIGE L', 'OM ACCESSOIRES', { uom: 'PIECE', inventory: 5 }),
  ],
  ofLines: [
    // Coffret : 2 OF concordants (sûr)
    ...[['OFL00003641', 1, '2026-12-11', 3562], ['OFL00003100', 2, '2026-06-02', 1000]].flatMap(([of, rank, d, q]) =>
      ['AR000284', 'AR000703', 'AR000884', 'AR003993'].map((c) => ({ of: of as string, rank: rank as number, outputItem: 'AR000415', outputQty: q as number, postedOn: d as string, component: c, consumed: q as number }))),
    // Vapo : un seul OF, jus en litres, pompe consommée à 1,03 (3 % de perte)
    { of: 'OFL00003642', rank: 1, outputItem: 'AR000703', outputQty: 3562, postedOn: '2026-12-11', component: 'AR0004481', consumed: 28.14 },
    { of: 'OFL00003642', rank: 1, outputItem: 'AR000703', outputQty: 3562, postedOn: '2026-12-11', component: 'AR002344', consumed: 3669 },
    { of: 'OFL00003642', rank: 1, outputItem: 'AR000703', outputQty: 3562, postedOn: '2026-12-11', component: 'AR002630', consumed: 3562 },
    // EDP 50 ml : deux OF différents (à vérifier)
    { of: 'OFL00003500', rank: 1, outputItem: 'AR003993', outputQty: 1000, postedOn: '2026-10-01', component: 'AR0004481', consumed: 50 },
    { of: 'OFL00003500', rank: 1, outputItem: 'AR003993', outputQty: 1000, postedOn: '2026-10-01', component: 'AR000062', consumed: 1000 },
    { of: 'OFL00003000', rank: 2, outputItem: 'AR003993', outputQty: 1000, postedOn: '2026-03-01', component: 'AR0004481', consumed: 60 },
    { of: 'OFL00003000', rank: 2, outputItem: 'AR003993', outputQty: 1000, postedOn: '2026-03-01', component: 'AR000062', consumed: 1000 },
  ],
  locations: [
    { code: '1LEROY', name: 'LE ROY LOGISTIQUE', city: 'ORMES' }, { code: '1PRINCIPAL', name: 'AXELIS', city: 'IVRY' },
    { code: '5COS', name: 'COSIMA ', city: 'TIGERY' }, { code: 'DF-COS', name: 'Z-DEF COSIMA ', city: 'TIGERY' },
    { code: 'V-PDT', name: 'PLACE DES TENDANCES', city: 'PANTIN' }, { code: 'M-COS', name: 'MODELE COSIMA', city: null },
    { code: 'Z-FOC', name: 'FOC', city: null },
  ],
  vendors: [
    { number: 'F91COS01', name: 'COSIMA SAS', country: 'FR', email: 'adv@cosima.test', blocked: false, lastActivity: '2026-12-01' },
    { number: 'F45LER01', name: 'LE ROY LOGISTIQUE', country: 'FR', email: null, blocked: false, lastActivity: '2026-12-10' },
    { number: 'F94AXE01', name: 'AXELIS', country: 'FR', email: null, blocked: false, lastActivity: '2026-03-01' },
    { number: 'FINDE01', name: 'INDE EXPORT', country: 'IN', email: null, blocked: false, lastActivity: '2022-01-01' },
  ],
  customers: [
    { number: 'C93PLA01', name: 'PLACE DES TENDANCES', country: 'FR', email: 'compta@pdt.test', blocked: false, lastInvoice: '2026-11-30', channel: 'DISTRIBFR', revenue24m: 1000 },
    { number: 'CUAEDU01', name: 'DUBAI BEAUTY', country: 'AE', email: 'a@b.test; c@d.test', blocked: false, lastInvoice: '2026-10-01', channel: 'DISTRIBEX', revenue24m: 50000 },
    { number: 'CUAEDU02', name: 'Dubai Beauty', country: 'AE', email: null, blocked: false, lastInvoice: '2026-09-01', channel: 'DISTRIBEX', revenue24m: 100 },
    { number: 'CLIENTTEST', name: 'CLIENT TEST', country: 'FR', email: null, blocked: false, lastInvoice: '2026-01-01', channel: 'VPC', revenue24m: 0 },
    { number: 'FINDE01', name: 'INDE IMPORTS', country: 'IN', email: null, blocked: false, lastInvoice: '2025-06-01', channel: 'DISTRIBEX', revenue24m: 300 },
  ],
};

const issueCodes = (d: ReturnType<typeof clean>, ref?: string) => d.issues.filter((i) => !ref || i.ref === ref).map((i) => i.code);

describe('nettoyage BC (règles)', () => {
  const d = clean(RAW);
  const it_ = (code: string) => d.items.find((i) => i.legacyRef === code)!;

  it('reconnaît les contenances et les EAN', () => {
    expect(volumesInName('VRAC GEL - BIDON 5L - GM')).toEqual([{ value: 5000, unit: 'ml' }]);
    expect(volumesInName('CARAMEL A EPILER 2KG')).toEqual([{ value: 2000, unit: 'g' }]);
    expect(volumesInName('N° 1192 - LAIT FACE 50ML')).toEqual([{ value: 50, unit: 'ml' }]);
    expect(eanValid(EAN_EDP)).toBe(true);
    expect(eanValid('3700448601064')).toBe(false);
    expect(kindOf({ category: '', type: 'Inventory', name: 'CARTON CALENDRIER' }).kind).toBe('packaging');
  });

  it('type, catégorie, unité, gamme et marqueurs', () => {
    expect(it_('AR000415')).toMatchObject({ kind: 'kit', volume: null, range: 'Ayurvédique', flags: ['sellable'] });
    expect(it_('AR003993')).toMatchObject({ kind: 'finished', volume: 50, volumeUnit: 'ml', flags: ['dangerous'] });
    expect(it_('AR0004481')).toMatchObject({ kind: 'bulk', unit: 'l', lotTracked: true });
    expect(it_('AR000368')).toMatchObject({ unit: 'kg', volume: 2000, volumeUnit: 'g' });
    expect(it_('AR0005174')).toMatchObject({ kind: 'marketing', unit: 'u' });
    expect(it_('AR0004518').kind).toBe('packaging');
    expect(issueCodes(d, 'AR0004518')).toContain('kind_unknown');
  });

  it("l'EAN reste au produit fini, l'étiquette garde un EAN imprimé", () => {
    expect(it_('AR003993')).toMatchObject({ ean: EAN_EDP, printedEan: null });
    expect(it_('AR000062')).toMatchObject({ ean: null, printedEan: EAN_EDP });
  });

  it('archive ce qui dort, signale le stock dormant et le stock négatif', () => {
    expect(it_('AR001111')).toMatchObject({ archived: true });
    expect(it_('AR001111').archiveReason).toMatch(/Aucun mouvement/);
    expect(it_('AR001112').archived).toBe(false);
    expect(issueCodes(d, 'AR001112')).toContain('dormant_stock');
    expect(it_('AR001113')).toMatchObject({ archived: true, archiveReason: 'Bloqué dans BC' });
    expect(issueCodes(d, 'AR001113')).toContain('blocked_with_stock');
    expect(it_('AR000368').stock).toBe(0);
    expect(issueCodes(d, 'AR000368')).toEqual(expect.arrayContaining(['stock_negative', 'cost_missing']));
  });

  it('déduit les nomenclatures des OF, avec pertes et niveau de confiance', () => {
    const kit = d.boms.find((b) => b.product === 'AR000415')!;
    expect(kit.confidence).toBe('sure');
    expect(kit.lines).toHaveLength(4);
    expect(kit.source).toMatch(/OFL00003641 du 11\/12\/2026.*confirmée par l'OF OFL00003100/);
    const vapo = d.boms.find((b) => b.product === 'AR000703')!;
    expect(vapo.confidence).toBe('probable');
    expect(vapo.lines.find((l) => l.component === 'AR002344')).toMatchObject({ qty: 1, scrapPct: 3 });
    expect(vapo.lines.find((l) => l.component === 'AR0004481')).toMatchObject({ qty: 0.0079, unit: 'l' });
    const edp = d.boms.find((b) => b.product === 'AR003993')!;
    expect(edp.confidence).toBe('to_check');
    expect(issueCodes(d, 'AR003993')).toContain('bom_unstable');
  });

  it('écarte une nomenclature en boucle', () => {
    const loop = clean({ ...RAW, ofLines: [...RAW.ofLines,
      { of: 'OFL9', rank: 1, outputItem: 'AR000284', outputQty: 1, postedOn: '2026-12-01', component: 'AR000415', consumed: 1 }] });
    expect(loop.boms.map((b) => b.product)).not.toContain('AR000415');
    expect(issueCodes(loop)).toContain('bom_cycle');
  });

  it('reprend les vraies nomenclatures BC à la place des OF et écarte les orphelines', () => {
    const l = (bom: string, line: number, component: string, qtyPer: number, unit: string, scrapPct = 0) => ({ bom, line, component, qtyPer, unit, scrapPct });
    const bc = clean({ ...RAW, bcBoms: {
      lines: [
        ...['AR000284', 'AR000703', 'AR000884', 'AR003993'].map((c, i) => l('NP1', (i + 1) * 10000, c, 1, 'UNITE')),
        l('NP2', 10000, 'AR0004481', 7.9, 'ML'), l('NP2', 20000, 'AR002344', 1, 'UNITE', 3), l('NP2', 30000, 'AR002630', 1, 'PIECE'),
        l('NP3', 10000, 'AR000062', 1, 'GR'),
        l('NP4', 10000, 'AR000284', 2, 'UNITE'),
      ],
      links: [{ item: 'AR000415', bom: 'NP1' }, { item: 'AR000703', bom: 'NP2' }, { item: 'AR003993', bom: 'NP3' }, { item: 'AR001111', bom: 'NP9' }],
    } });
    const kit = bc.boms.find((b) => b.product === 'AR000415')!;
    expect(kit).toMatchObject({ confidence: 'sure', source: 'Nomenclature BC NP1' });
    expect(kit.lines).toHaveLength(4);
    const vapo = bc.boms.find((b) => b.product === 'AR000703')!;
    expect(vapo.lines.find((x) => x.component === 'AR0004481')).toMatchObject({ qty: 0.0079, unit: 'l' });
    expect(vapo.lines.find((x) => x.component === 'AR002344')).toMatchObject({ qty: 1, scrapPct: 3 });
    // Grammes pour un article géré à l'unité : quantité reprise, nomenclature à vérifier.
    expect(bc.boms.find((b) => b.product === 'AR003993')!.confidence).toBe('to_check');
    expect(issueCodes(bc, 'AR003993')).toEqual(['unit_mismatch']);
    expect(bc.excluded).toEqual(expect.arrayContaining([
      { entity: 'nomenclature', ref: 'NP4', reason: 'Nomenclature BC rattachée à aucun article' },
      { entity: 'nomenclature', ref: 'AR001111', reason: 'Nomenclature NP9 absente du classeur' },
    ]));
  });

  it('tiers : rôles, canaux, archivage, comptes de test, codes partagés, doublons', () => {
    const p = (code: string) => d.parties.find((x) => x.code === code)!;
    expect(p('F91COS01').roles).toEqual(['vendor', 'subcontractor']);
    expect(p('F45LER01').roles).toEqual(['vendor', 'logistician']);
    expect(p('CUAEDU01')).toMatchObject({ roles: ['distributor'], channel: 'EXPORT', email: 'a@b.test', archived: false });
    expect(p('CLIENTTEST')).toMatchObject({ archived: true, archiveReason: 'Compte de test ou code incomplet' });
    expect(p('FINDE01-C')).toMatchObject({ name: 'INDE IMPORTS' });
    expect(issueCodes(d, 'FINDE01')).toContain('code_collision');
    expect(issueCodes(d, 'CUAEDU01')).toContain('name_duplicate');
  });

  it('emplacements : types, partenaires, modèles écartés, ancien logisticien archivé', () => {
    const l = (code: string) => d.locations.find((x) => x.code === code);
    expect(l('1LEROY')).toMatchObject({ kind: 'warehouse', party: 'F45LER01', archived: false });
    expect(l('1PRINCIPAL')).toMatchObject({ kind: 'warehouse', party: 'F94AXE01', archived: true });
    expect(l('5COS')).toMatchObject({ kind: 'subcontractor', party: 'F91COS01' });
    expect(l('DF-COS')).toMatchObject({ kind: 'defective', party: 'F91COS01' });
    expect(l('V-PDT')).toMatchObject({ kind: 'consignment', party: 'C93PLA01' });
    expect(l('Z-FOC')).toMatchObject({ kind: 'virtual' });
    expect(l('M-COS')).toBeUndefined();
    expect(d.excluded).toContainEqual({ entity: 'emplacement', ref: 'M-COS', reason: 'Modèle BC, sans stock' });
  });
});

describe('chargement dans une marque et contrôles', () => {
  let ctx = { brandId: '', userId: '' };

  beforeAll(async () => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query('DROP SCHEMA IF EXISTS bcmirror CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await c.end();
    await migrate(url);
    getPool(url);
    const brandId = '00000000-0000-4000-8000-000000000b0c';
    const userId = '00000000-0000-4000-8000-0000000000aa';
    await withContext({ brandId, userId }, async (db) => {
      await db.query(`INSERT INTO brands (id, name, slug) VALUES ($1, 'LSDS (reprise BC)', 'lsds-reprise')`, [brandId]);
      await db.query(`INSERT INTO users (id, email, name, password_hash) VALUES ($1, 'dir@reprise.test', 'Dir', 'x')`, [userId]);
      await db.query(`INSERT INTO memberships (brand_id, user_id, roles) VALUES ($1, $2, '{direction}')`, [brandId, userId]);
    });
    ctx = { brandId, userId };
  });

  afterAll(async () => { await closePool(); });

  it("l'essai à blanc contrôle tout mais ne garde que le rapport et les anomalies", async () => {
    const data = clean(RAW);
    const run = await withContext(ctx, (db) => loadClean(db, RAW, data, { mode: 'dry_run' }));
    expect(run.controls.filter((c) => !c.ok)).toEqual([]);
    expect(run.counts.items_created).toBe(RAW.items.length);
    await withContext(ctx, async (db) => {
      expect((await db.query('SELECT count(*)::int AS n FROM products')).rows[0].n).toBe(0);
      expect((await db.query(`SELECT count(*)::int AS n FROM data_issues WHERE run_id = $1`, [run.runId])).rows[0].n).toBe(data.issues.length);
      expect((await db.query(`SELECT mode FROM import_runs WHERE id = $1`, [run.runId])).rows[0].mode).toBe('dry_run');
    });
  });

  it('le chargement pose articles, nomenclatures, tiers, emplacements et stock, puis se rejoue sans doublon', async () => {
    const data = clean(RAW);
    const run = await withContext(ctx, (db) => loadClean(db, RAW, data, { mode: 'load' }));
    expect(run.controls.filter((c) => !c.ok)).toEqual([]);
    await withContext(ctx, async (db) => {
      const kit = (await db.query(`SELECT b.confidence, b.source, c.unit_cost FROM boms b JOIN products p ON p.id = b.product_id
        LEFT JOIN bom_costs c ON c.bom_id = b.id WHERE p.sku = 'AR000415' AND b.active`)).rows[0];
      expect(kit.confidence).toBe('sure');
      const jus = (await db.query(`SELECT l.qty FROM bom_lines l JOIN products p ON p.id = l.component_id WHERE p.sku = 'AR0004481' ORDER BY l.qty LIMIT 1`)).rows[0];
      expect(Number(jus.qty)).toBe(0.0079);
      const stock = (await db.query(`SELECT sum(m.qty)::float8 AS q FROM stock_movements m JOIN locations l ON l.id = m.location_id
        JOIN products p ON p.id = m.product_id WHERE l.code = $1 AND p.sku = 'AR0004481'`, [STOCK_LOCATION])).rows[0];
      expect(stock.q).toBe(12.5);
      const cat = (await db.query(`SELECT c.name FROM products p JOIN product_categories c ON c.id = p.category_id WHERE p.sku = 'AR003993'`)).rows[0];
      expect(cat.name).toBe('Corps · Eaux de parfum');
      expect((await db.query(`SELECT archived_at IS NOT NULL AS a FROM products WHERE sku = 'AR001111'`)).rows[0].a).toBe(true);
    });
    // Deuxième passage : rien ne change, rien n'est dupliqué.
    const again = await withContext(ctx, (db) => loadClean(db, RAW, clean(RAW), { mode: 'load' }));
    expect(again.controls.filter((c) => !c.ok)).toEqual([]);
    expect(again.counts.items_created ?? 0).toBe(0);
    expect(again.counts.boms_unchanged).toBe(3);
    expect(again.counts.stock_adjusted ?? 0).toBe(0);
  });

  it('le rapport et le classeur de travail se génèrent', () => {
    const data = clean(RAW);
    const md = markdownReport(RAW, data, { runId: 'x', mode: 'dry_run', counts: {}, controls: [{ label: 'a', expected: 1, actual: 1, ok: true }], issues: { error: 1, warning: 2, info: 3 } });
    expect(md).toMatch(/Tous les contrôles sont justes/);
    const wb = readXlsx(new Uint8Array(workbook(data)));
    expect(Object.keys(wb)).toEqual(['Anomalies', 'Articles', 'Nomenclatures', 'Tiers', 'Emplacements', 'Catégories', 'Écartés']);
    expect(wb.Articles!.length).toBe(RAW.items.length + 1);
  });

  it('lit le miroir BC Explorer en lecture seule', async () => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    await c.query(`CREATE SCHEMA bcmirror; SET search_path = bcmirror;
      CREATE TABLE items (number text, displayname text, itemcategorycode text, baseunitofmeasurecode text, type text, blocked int, gtin text, inventory real, unitprice real, unitcost real);
      CREATE TABLE item_attributes (itemnumber text, attributename text, valuetext text);
      CREATE TABLE itemledgerentries (itemnumber text, postingdate text, entrytype text, documentnumber text, quantity real);
      CREATE TABLE locations (code text, displayname text, city text);
      CREATE TABLE vendors (number text, displayname text, country text, email text, blocked text);
      CREATE TABLE vendorledgerentries (vendorno text, postingdate text);
      CREATE TABLE customers (number text, displayname text, country text, email text, blocked text);
      CREATE TABLE salesinvoices (customernumber text, invoicedate text, shortcutdimension1code text, totalamountexcludingtax real);
      INSERT INTO items VALUES ('AR1', 'COFFRET', 'PF COFFRET CORPS', 'UNITE', 'Inventory', 0, '', 3, 10, 2), ('AR2', 'EDP 50ML', 'PF CORPS EDP', 'UNITE', 'Inventory', 1, '', 0, 0, 0);
      INSERT INTO item_attributes VALUES ('AR1', 'Senteur', 'BALI - Lotus'), ('AR1', 'Vente', 'Oui');
      INSERT INTO itemledgerentries VALUES ('AR1', '2026-12-01', 'Output', 'OFL1', 10), ('AR2', '2026-12-01', 'Consumption', 'OFL1', -20),
        ('AR1', '2026-06-01', 'Output', 'OFL0', 5), ('AR2', '2026-06-01', 'Consumption', 'OFL0', -10), ('AR1', '2026-12-05', 'Sale', 'BL1', -1);
      INSERT INTO locations VALUES ('1LEROY', 'LE ROY LOGISTIQUE', 'ORMES');
      INSERT INTO vendors VALUES ('F1', 'LE ROY LOGISTIQUE', 'FR', null, 'All');
      INSERT INTO vendorledgerentries VALUES ('F1', '2026-12-01');
      INSERT INTO customers VALUES ('C1', 'CLIENT', 'FR', 'c@x.test', '_x0020_');
      INSERT INTO salesinvoices VALUES ('C1', '2026-11-01', 'DISTRIBFR', 100), ('C1', '2026-10-01', 'DISTRIBFR', 50);`);
    await c.end();
    const raw = await readBcMirror(`${url}?options=-c%20search_path%3Dbcmirror`, { asOf: '2026-12-15' });
    expect(raw.items.find((i) => i.number === 'AR1')).toMatchObject({ lastMove: '2026-12-05', attributes: { Senteur: 'BALI - Lotus', Vente: 'Oui' }, blocked: false });
    expect(raw.items.find((i) => i.number === 'AR2')!.blocked).toBe(true);
    expect(raw.ofLines.filter((l) => l.rank === 1)).toEqual([{ of: 'OFL1', rank: 1, outputItem: 'AR1', outputQty: 10, postedOn: '2026-12-01', component: 'AR2', consumed: 20 }]);
    expect(raw.vendors[0]).toMatchObject({ blocked: true, lastActivity: '2026-12-01' });
    expect(raw.customers[0]).toMatchObject({ blocked: false, channel: 'DISTRIBFR', revenue24m: 150, lastInvoice: '2026-11-01' });
    expect(clean(raw).boms[0]).toMatchObject({ product: 'AR1', confidence: 'sure', lines: [{ component: 'AR2', qty: 2 }] });
  });
});
