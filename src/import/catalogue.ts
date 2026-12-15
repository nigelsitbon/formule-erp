import type pg from 'pg';
import { loadSettings, nextCode, type Kind } from '../brand-settings.js';
import { HttpError } from '../errors.js';
import { addSupplier, ensureLot, partyId, productId, setChannelPrice, subcontractorLocation, upsertBom } from '../routes/catalogue.js';
import type { Sheets } from './xlsx.js';

// Import du modèle Excel « catalogue » : c'est ainsi qu'une petite marque arrive, avec ses classeurs.
// Tout se fait dans une transaction : si une ligne est fausse, rien n'est écrit et le rapport dit où.
// Réimporter le même fichier ne crée pas de doublon (tiers et produits par code, stock ramené à la quantité indiquée).

export type RowAction = 'create' | 'update' | 'unchanged' | 'error';
export interface RowResult { spec: string; row: number; key: string; label: string; action: RowAction; detail?: string }

export interface ImportReport {
  ok: boolean;
  counts: Record<string, number>;
  errors: { sheet: string; row: number; message: string }[];
  rows: RowResult[];
  summary: Record<string, Record<RowAction, number>>;
}

const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9%]+/g, ' ').trim();

const ROLE_WORDS: Record<string, string> = {
  fournisseur: 'vendor', facconnier: 'subcontractor', faconnier: 'subcontractor', 'sous traitant': 'subcontractor',
  client: 'customer', distributeur: 'distributor', logisticien: 'logistician',
};
const KIND_WORDS: Record<string, string> = {
  'produit fini': 'finished', pf: 'finished', fini: 'finished', composant: 'packaging', mp: 'raw_material',
  'matiere premiere': 'raw_material', emballage: 'packaging', 'article de conditionnement': 'packaging', ac: 'packaging',
  packaging: 'packaging', conditionnement: 'packaging', coffret: 'kit', kit: 'kit', cf: 'kit', 'lot cadeau': 'kit',
  vrac: 'bulk', 'semi fini': 'bulk', service: 'service',
};

// ------------------------------------------------------------------ Ce que l'outil sait lire
// Chaque marque a ses propres classeurs : on décrit ici les champs attendus, la correspondance avec
// les colonnes du fichier est proposée automatiquement (par les noms habituels) puis ajustée à l'écran.
interface FieldSpec { key: string; label: string; required?: boolean; aliases: string[] }
export interface SheetSpec { key: string; label: string; sheetNames: string[]; fields: FieldSpec[] }

export const SPECS: SheetSpec[] = [
  { key: 'tiers', label: 'Tiers', sheetNames: ['tiers', 'fournisseurs', 'partenaires', 'contacts'], fields: [
    { key: 'code', label: 'Code', required: true, aliases: ['code', 'code tiers', 'n°', 'no'] },
    { key: 'name', label: 'Nom', required: true, aliases: ['nom', 'raison sociale', 'societe', 'fournisseur'] },
    { key: 'roles', label: 'Rôles', required: true, aliases: ['roles', 'role', 'type', 'categorie'] },
    { key: 'country', label: 'Pays', aliases: ['pays', 'country', 'code pays'] },
    { key: 'email', label: 'E-mail', aliases: ['email', 'e mail', 'mail', 'courriel'] },
  ] },
  { key: 'produits', label: 'Produits', sheetNames: ['produits', 'articles', 'catalogue', 'references'], fields: [
    { key: 'sku', label: 'Référence', required: true, aliases: ['reference', 'ref', 'sku', 'code article', 'n° article', 'article'] },
    { key: 'name', label: 'Nom', required: true, aliases: ['nom', 'designation', 'libelle', 'description'] },
    { key: 'kind', label: 'Type', required: true, aliases: ['type', 'type article', 'nature', 'famille'] },
    { key: 'range', label: 'Gamme', aliases: ['gamme', 'collection', 'ligne'] },
    { key: 'volume', label: 'Contenance', aliases: ['contenance', 'volume', 'poids'] },
    { key: 'volumeUnit', label: 'Unité de contenance', aliases: ['unite contenance', 'unite volume', 'unite'] },
    { key: 'ean', label: 'EAN', aliases: ['ean', 'gencode', 'gencod', 'ean13', 'code barre'] },
    { key: 'lot', label: 'Suivi par lot', aliases: ['suivi par lot', 'lot', 'gestion lot'] },
    { key: 'legacyRef', label: 'Ancienne référence', aliases: ['ancienne reference', 'ancienne ref', 'ancien code', 'code bc', 'ref bc', 'ancien sku'] },
  ] },
  { key: 'achats', label: 'Prix d\'achat', sheetNames: ['achats', 'prix achat', 'prix d achat', 'fournisseurs prix', 'tarifs fournisseurs'], fields: [
    { key: 'sku', label: 'Référence article', required: true, aliases: ['reference', 'sku', 'composant', 'ref', 'article'] },
    { key: 'vendor', label: 'Code fournisseur', required: true, aliases: ['fournisseur', 'code fournisseur'] },
    { key: 'vendorRef', label: 'Réf. fournisseur', aliases: ['ref fournisseur', 'reference fournisseur'] },
    { key: 'description', label: 'Description fournisseur', aliases: ['description fournisseur', 'description'] },
    { key: 'unitPrice', label: 'Prix unitaire HT', aliases: ['prix unitaire', 'pu', 'prix unitaire ht', 'pu ht', 'prix'] },
    { key: 'perThousand', label: 'Prix au mille HT', aliases: ['prix au mille', 'prix par mille ht', 'prix au mille ht', 'prix 1000'] },
    { key: 'moq', label: 'Minimum de commande', aliases: ['moq', 'minimum', 'qte mini'] },
    { key: 'packaging', label: 'Conditionnement', aliases: ['conditionnement', 'conditionne', 'colisage'] },
    { key: 'quoteRef', label: 'N° de devis', aliases: ['n devis', 'no devis', 'numero devis', 'ref devis', 'devis'] },
    { key: 'quotedOn', label: 'Date du devis', aliases: ['date devis', 'date du devis'] },
    { key: 'validUntil', label: 'Valable jusqu\'au', aliases: ['valable jusqu au', 'validite', 'fin de validite', 'date de validite'] },
  ] },
  { key: 'nomenclatures', label: 'Nomenclatures', sheetNames: ['nomenclatures', 'nomenclature', 'bom', 'compositions'], fields: [
    { key: 'product', label: 'Produit fini', required: true, aliases: ['produit', 'produit fini', 'sku produit', 'pf', 'article'] },
    { key: 'subcontractor', label: 'Façonnier', aliases: ['faconnier', 'sous traitant', 'conditionneur'] },
    { key: 'processing', label: 'Coût de façon', aliases: ['facon', 'cout de facon', 'prix facon'] },
    { key: 'component', label: 'Composant', required: true, aliases: ['composant', 'sku composant', 'ref composant'] },
    { key: 'qty', label: 'Quantité', aliases: ['quantite', 'qte', 'qte pour 1 produit'] },
    { key: 'unit', label: 'Unité', aliases: ['unite'] },
    { key: 'scrap', label: 'Perte %', aliases: ['perte %', 'perte', 'gache'] },
  ] },
  { key: 'prix', label: 'Prix de vente', sheetNames: ['prix', 'tarifs', 'prix de vente', 'tarif'], fields: [
    { key: 'sku', label: 'Référence', required: true, aliases: ['produit', 'sku', 'reference', 'ref', 'article', 'code article'] },
    { key: 'channel', label: 'Canal', required: true, aliases: ['canal', 'circuit', 'tarif'] },
    { key: 'price', label: 'Prix HT', aliases: ['prix ht', 'prix', 'pv ht'] },
    { key: 'ttc', label: 'Prix TTC', aliases: ['prix ttc', 'pv ttc', 'ppc', 'ppc ttc'] },
    { key: 'vat', label: 'TVA %', aliases: ['tva', 'tva %', 'taux tva'] },
  ] },
  { key: 'stock', label: 'Stock', sheetNames: ['stock', 'stocks', 'inventaire'], fields: [
    { key: 'sku', label: 'Référence', required: true, aliases: ['sku', 'reference', 'composant', 'produit', 'ref', 'article', 'code article'] },
    { key: 'location', label: 'Emplacement', required: true, aliases: ['emplacement', 'entrepot', 'faconnier', 'depot', 'magasin'] },
    { key: 'lot', label: 'Lot', aliases: ['lot', 'n° lot', 'numero de lot'] },
    { key: 'qty', label: 'Quantité', required: true, aliases: ['quantite', 'qte', 'stock'] },
  ] },
];

/** Pour chaque type de données : la feuille source (ou null) et, pour chaque champ, l'index de colonne (ou null). */
export type Mapping = Record<string, { sheet: string | null; columns: Record<string, number | null> }>;

const headerRowOf = (rows: string[][]) => rows.findIndex((r) => r.some((c) => c && c.trim()));

function guessColumns(spec: SheetSpec, header: string[]): Record<string, number | null> {
  const h = header.map((x) => norm(x ?? ''));
  const used = new Set<number>();
  const out: Record<string, number | null> = {};
  // D'abord les noms exacts, ensuite les noms qui commencent pareil ; une colonne ne sert qu'une fois.
  for (const pass of ['exact', 'prefix'] as const) {
    for (const f of spec.fields) {
      if (out[f.key] !== undefined && out[f.key] !== null) continue;
      const i = h.findIndex((x, i) => !used.has(i) && x && f.aliases.some((a) => (pass === 'exact' ? x === norm(a) : x.startsWith(norm(a) + ' '))));
      out[f.key] = i >= 0 ? i : null;
      if (i >= 0) used.add(i);
    }
  }
  return out;
}

export function proposeMapping(sheets: Sheets): Mapping {
  const names = Object.keys(sheets);
  const mapping: Mapping = {};
  const taken = new Set<string>();
  for (const spec of SPECS) {
    let sheet = names.find((n) => !taken.has(n) && spec.sheetNames.includes(norm(n)))
      ?? names.find((n) => !taken.has(n) && spec.sheetNames.some((s) => norm(n).includes(s)));
    if (!sheet) {
      // Sinon la feuille dont les en-têtes ressemblent le plus aux champs obligatoires.
      let best = 0;
      for (const n of names) {
        if (taken.has(n)) continue;
        const rows = sheets[n]!;
        const cols = guessColumns(spec, rows[headerRowOf(rows)] ?? []);
        const score = spec.fields.filter((f) => f.required && cols[f.key] !== null).length;
        if (score === spec.fields.filter((f) => f.required).length && score > best) { best = score; sheet = n; }
      }
    }
    if (sheet) taken.add(sheet);
    const rows = sheet ? sheets[sheet]! : [];
    mapping[spec.key] = { sheet: sheet ?? null, columns: sheet ? guessColumns(spec, rows[headerRowOf(rows)] ?? []) : {} };
  }
  return mapping;
}

/** Ce que l'écran de correspondance affiche : feuilles, en-têtes, premières lignes, et la proposition. */
export function analyzeWorkbook(sheets: Sheets) {
  return {
    sheets: Object.entries(sheets).map(([name, rows]) => {
      const at = headerRowOf(rows);
      const body = at < 0 ? [] : rows.slice(at + 1).filter((r) => r.some((c) => c && c.trim()));
      return { name, header: at < 0 ? [] : rows[at]!, rowCount: body.length, sample: body.slice(0, 5) };
    }),
    specs: SPECS.map(({ key, label, fields }) => ({ key, label, fields: fields.map(({ key, label, required }) => ({ key, label, required: !!required })) })),
    mapping: proposeMapping(sheets),
  };
}

function rowsOf(sheets: Sheets, mapping: Mapping, specKey: string) {
  const m = mapping[specKey];
  if (!m?.sheet || !sheets[m.sheet]) return [];
  const rows = sheets[m.sheet]!;
  const headerAt = headerRowOf(rows);
  if (headerAt < 0) return [];
  const index = m.columns;
  return rows.slice(headerAt + 1)
    .map((r, i) => ({ line: headerAt + i + 2,
      has: (f: string) => index[f] !== null && index[f] !== undefined,
      get: (f: string) => (index[f] === null || index[f] === undefined ? '' : (r[index[f]!] ?? '').trim()) }))
    .filter((r) => Object.keys(index).some((f) => r.get(f)));
}

function number(raw: string, field: string): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.replace(/\s|€/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) throw new HttpError(400, `${field} : « ${raw} » n'est pas un nombre`);
  return n;
}
const yes = (raw: string) => !['non', 'no', 'false', '0'].includes(norm(raw));

// recode : les articles nouveaux reçoivent un code de la codification de la marque ; le code du fichier devient leur ancienne référence.
export async function importCatalogue(db: pg.PoolClient, sheets: Sheets, mapping: Mapping = proposeMapping(sheets), opts: { recode?: boolean } = {}): Promise<ImportReport> {
  const settings = opts.recode ? await loadSettings(db) : null;
  const report: ImportReport = { ok: true, counts: {}, errors: [], rows: [], summary: {} };
  const count = (k: string) => { report.counts[k] = (report.counts[k] ?? 0) + 1; };
  const eur = (n: number) => `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} €`;
  const shown = (v: unknown) => (v === null || v === undefined || v === '' ? 'vide' : v === true ? 'oui' : v === false ? 'non' : String(v));
  const changes = (pairs: [string, unknown, unknown][]) =>
    pairs.filter(([, a, b]) => String(a ?? '') !== String(b ?? '')).map(([label, a, b]) => `${label} ${shown(a)} → ${shown(b)}`);

  // Chaque ligne a son point de sauvegarde : une erreur est notée sans masquer les suivantes.
  // La fonction renvoie ce qui s'est passé pour la ligne : création, mise à jour (avec le détail) ou inchangée.
  type Outcome = { key: string; label?: string; action: Exclude<RowAction, 'error'>; detail?: string };
  const each = async (specKey: string, rows: ReturnType<typeof rowsOf>, keyOf: (r: (typeof rows)[number]) => string,
    fn: (r: (typeof rows)[number]) => Promise<Outcome>) => {
    const label = SPECS.find((x) => x.key === specKey)!.label;
    if (!rows.length) return;
    const sum = (report.summary[specKey] ??= { create: 0, update: 0, unchanged: 0, error: 0 });
    for (const r of rows) {
      await db.query('SAVEPOINT import_row');
      try {
        const o = await fn(r);
        await db.query('RELEASE SAVEPOINT import_row');
        report.rows.push({ spec: specKey, row: r.line, key: o.key, label: o.label ?? '', action: o.action, detail: o.detail });
        sum[o.action]++;
        if (o.action !== 'unchanged') count(specKey);
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT import_row');
        const message = e instanceof Error ? e.message : String(e);
        report.errors.push({ sheet: label, row: r.line, message });
        report.rows.push({ spec: specKey, row: r.line, key: keyOf(r), label: '', action: 'error', detail: message });
        sum.error++;
      }
    }
  };

  await each('tiers', rowsOf(sheets, mapping, 'tiers'), (r) => r.get('code'), async (r) => {
    const roles = r.get('roles').split(/[,;/]/).map((x) => ROLE_WORDS[norm(x)] ?? norm(x)).filter(Boolean);
    if (!r.get('code') || !r.get('name')) throw new Error('code et nom obligatoires');
    const bad = roles.find((x) => !['vendor', 'subcontractor', 'customer', 'distributor', 'logistician'].includes(x));
    if (bad || !roles.length) throw new Error(`rôle inconnu : ${bad ?? '(vide)'} (fournisseur, façonnier, client, distributeur ou logisticien)`);
    const country = r.get('country').toUpperCase().slice(0, 2);
    const before = (await db.query<{ name: string; roles: string[]; country: string | null; email: string | null }>(
      'SELECT name, roles::text[] AS roles, country, email FROM parties WHERE code = $1', [r.get('code')])).rows[0];
    await db.query(
      `INSERT INTO parties (brand_id, code, name, roles, country, email) VALUES (app_brand(), $1, $2, $3::party_role[], NULLIF($4, ''), NULLIF($5, ''))
       ON CONFLICT (brand_id, code) DO UPDATE SET name = EXCLUDED.name,
         roles = ARRAY(SELECT DISTINCT unnest(parties.roles || EXCLUDED.roles)), country = COALESCE(EXCLUDED.country, parties.country),
         email = COALESCE(EXCLUDED.email, parties.email)`,
      [r.get('code'), r.get('name'), roles, country, r.get('email')]);
    const o = { key: r.get('code'), label: r.get('name') };
    if (!before) return { ...o, action: 'create' };
    const diff = changes([['nom', before.name, r.get('name')], ['rôle ajouté', '', roles.filter((x) => !before.roles.includes(x)).join()],
      ['pays', country ? before.country : '', country], ['e-mail', r.get('email') ? before.email : '', r.get('email')]]);
    return diff.length ? { ...o, action: 'update', detail: diff.join(' ; ') } : { ...o, action: 'unchanged' };
  });

  await each('produits', rowsOf(sheets, mapping, 'produits'), (r) => r.get('sku'), async (r) => {
    const kind = KIND_WORDS[norm(r.get('kind'))] ?? (['finished', 'kit', 'raw_material', 'packaging', 'bulk', 'service'].includes(r.get('kind')) ? r.get('kind') : r.get('kind') === 'component' ? 'packaging' : '');
    if (!r.get('sku') || !r.get('name')) throw new Error('référence et nom obligatoires');
    if (!kind) throw new Error(`type inconnu : « ${r.get('kind')} » (produit fini, coffret, vrac, matière première, conditionnement ou service)`);
    const unit = norm(r.get('volumeUnit'));
    const fileCode = r.get('sku');
    // Un article déjà connu, par son code ou son ancienne référence, garde son code : un code attribué est figé.
    const before = (await db.query(
      `SELECT id, sku, legacy_ref, name, kind::text AS kind, range_name, volume, volume_unit, ean, lot_tracked FROM products
       WHERE sku = $1 OR lower(legacy_ref) = lower($1) OR ($2 <> '' AND lower(legacy_ref) = lower($2))
       ORDER BY (sku = $1) DESC LIMIT 1`, [fileCode, r.get('legacyRef')])).rows[0];
    // Une colonne absente du fichier ne vide pas l'information déjà connue : on garde l'existant.
    const keep = <T>(field: string, value: T, existing: T) => (r.has(field) || !before ? value : existing);
    const sku: string = before?.sku ?? (settings ? await nextCode(db, settings, kind as Kind) : fileCode);
    const legacy = r.get('legacyRef') || (before ? before.legacy_ref : settings ? fileCode : null) || null;
    const vals = { name: r.get('name'), kind, legacy,
      range: keep('range', r.get('range') || null, before?.range_name),
      volume: keep('volume', number(r.get('volume'), 'contenance') ?? null, before?.volume === null || before?.volume === undefined ? null : Number(before.volume)),
      unit: keep('volumeUnit', ['ml', 'g'].includes(unit) ? unit : null, before?.volume_unit),
      ean: keep('ean', r.get('ean') || null, before?.ean),
      lot: keep('lot', r.get('lot') ? yes(r.get('lot')) : ['finished', 'kit', 'bulk', 'raw_material'].includes(kind), before?.lot_tracked) };
    if (before) {
      await db.query(
        `UPDATE products SET name = $2, kind = $3, range_name = $4, volume = $5, volume_unit = $6, ean = $7, lot_tracked = $8, legacy_ref = $9 WHERE id = $1`,
        [before.id, vals.name, kind, vals.range, vals.volume, vals.unit, vals.ean, vals.lot, vals.legacy]);
    } else {
      await db.query(
        `INSERT INTO products (brand_id, sku, name, kind, unit, range_name, volume, volume_unit, ean, lot_tracked, legacy_ref)
         VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [sku, vals.name, kind, ['raw_material', 'bulk'].includes(kind) ? 'kg' : 'u', vals.range, vals.volume, vals.unit, vals.ean, vals.lot, vals.legacy]);
    }
    const o = { key: sku, label: vals.legacy && vals.legacy !== sku ? `${vals.name} · ancienne réf. ${vals.legacy}` : vals.name };
    if (!before) return { ...o, action: 'create' };
    const diff = changes([['nom', before.name, vals.name], ['type', before.kind, kind], ['gamme', before.range_name, vals.range],
      ['contenance', before.volume === null ? null : Number(before.volume), vals.volume], ['unité', before.volume_unit, vals.unit],
      ['EAN', before.ean, vals.ean], ['suivi par lot', before.lot_tracked, vals.lot], ['ancienne réf.', before.legacy_ref, vals.legacy]]);
    return diff.length ? { ...o, action: 'update', detail: diff.join(' ; ') } : { ...o, action: 'unchanged' };
  });

  await each('achats', rowsOf(sheets, mapping, 'achats'), (r) => `${r.get('sku')} · ${r.get('vendor')}`, async (r) => {
    const unit = number(r.get('unitPrice'), 'prix unitaire') ?? (number(r.get('perThousand'), 'prix au mille') ?? NaN) / 1000;
    if (!Number.isFinite(unit)) throw new Error('prix unitaire ou prix au mille obligatoire');
    const before = (await db.query<{ unit_price: string }>(
      `SELECT ps.unit_price FROM product_suppliers ps JOIN products p ON p.id = ps.product_id JOIN parties v ON v.id = ps.vendor_id
       WHERE (p.sku = $1 OR lower(p.legacy_ref) = lower($1)) AND v.code = $2 AND ps.vendor_ref = $3`, [r.get('sku'), r.get('vendor'), r.get('vendorRef')])).rows[0];
    await addSupplier(db, r.get('sku'), { vendorCode: r.get('vendor'), vendorRef: r.get('vendorRef') || undefined,
      vendorDescription: r.get('description') || undefined, unitPrice: unit, moq: number(r.get('moq'), 'MOQ'),
      packaging: r.get('packaging') || undefined, isDefault: true,
      source: r.get('quoteRef') ? 'quote' : 'manual', sourceRef: r.get('quoteRef') || undefined,
      quotedOn: toDate(r.get('quotedOn'), 'date du devis'), validUntil: toDate(r.get('validUntil'), 'validité') });
    const o = { key: `${r.get('sku')} · ${r.get('vendor')}`, label: eur(unit) };
    if (!before) return { ...o, action: 'create' };
    return Number(before.unit_price) === unit ? { ...o, action: 'unchanged' }
      : { ...o, action: 'update', detail: `Prix ${eur(Number(before.unit_price))} → ${eur(unit)}` };
  });

  // Les lignes de nomenclature sont regroupées par produit et façonnier, puis enregistrées en une version.
  const bomRows = rowsOf(sheets, mapping, 'nomenclatures');
  const groups = new Map<string, typeof bomRows>();
  for (const r of bomRows) {
    const k = `${r.get('product')}|${r.get('subcontractor')}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const rows of groups.values()) {
    const first = rows[0]!;
    const key = `${first.get('product')}${first.get('subcontractor') ? ` chez ${first.get('subcontractor')}` : ''}`;
    await each('nomenclatures', [first], () => key, async () => {
      const lines = rows.map((r) => ({ componentSku: r.get('component'), qty: number(r.get('qty'), 'quantité') ?? 1,
        unit: r.get('unit') || 'u', scrapPct: number(r.get('scrap'), 'perte') ?? 0 }));
      const processing = rows.map((r) => number(r.get('processing'), 'façon')).find((x) => x !== undefined) ?? 0;
      const label = `${lines.length} composant${lines.length > 1 ? 's' : ''}, façon ${eur(processing)}`;
      const state = await activeBomState(db, first.get('product'), first.get('subcontractor'), processing, lines);
      if (state === 'same') return { key, label, action: 'unchanged' };
      const saved = await upsertBom(db, { productSku: first.get('product'), subcontractorCode: first.get('subcontractor') || undefined,
        processingCost: processing, outputQty: 1, lines });
      return state === 'none' ? { key, label, action: 'create' }
        : { key, label, action: 'update', detail: `Nouvelle version (v${saved.version}), l'ancienne est archivée` };
    });
  }

  await each('prix', rowsOf(sheets, mapping, 'prix'), (r) => `${r.get('sku')} · ${r.get('channel').toUpperCase()}`, async (r) => {
    // Les prix sont stockés HT. Un prix public TTC est accepté et ramené en HT (TVA 20 % par défaut).
    const ttc = number(r.get('ttc'), 'prix TTC');
    const vat = number(r.get('vat'), 'TVA') ?? 20;
    const price = number(r.get('price'), 'prix') ?? (ttc === undefined ? undefined : Math.round((ttc / (1 + vat / 100)) * 100) / 100);
    if (price === undefined) throw new Error('prix HT ou prix TTC obligatoire');
    const channel = r.get('channel').toUpperCase();
    const before = (await db.query<{ unit_price: string }>(
      `SELECT cp.unit_price FROM channel_prices cp JOIN channels c ON c.id = cp.channel_id JOIN products p ON p.id = cp.product_id
       WHERE (p.sku = $1 OR lower(p.legacy_ref) = lower($1)) AND c.code = $2 AND cp.valid_from <= CURRENT_DATE ORDER BY cp.valid_from DESC LIMIT 1`, [r.get('sku'), channel])).rows[0];
    if (before && Number(before.unit_price) === price) return { key: `${r.get('sku')} · ${channel}`, label: `${eur(price)} HT`, action: 'unchanged' };
    await setChannelPrice(db, channel, r.get('sku'), price);
    const o = { key: `${r.get('sku')} · ${channel}`, label: `${eur(price)} HT${ttc !== undefined ? ` (${eur(ttc)} TTC)` : ''}` };
    return before ? { ...o, action: 'update', detail: `${eur(Number(before.unit_price))} → ${eur(price)}` } : { ...o, action: 'create' };
  });

  // Stock : la quantité indiquée devient le stock de l'emplacement (on enregistre l'écart, avec sa raison).
  await each('stock', rowsOf(sheets, mapping, 'stock'), (r) => `${r.get('sku')} · ${r.get('location')}`, async (r) => {
    const pid = await productId(db, r.get('sku'));
    const loc = await locationFor(db, r.get('location'));
    const lot = r.get('lot') ? await ensureLot(db, pid, r.get('lot')) : null;
    const target = number(r.get('qty'), 'quantité') ?? 0;
    const current = Number((await db.query<{ q: string }>(
      `SELECT COALESCE(SUM(qty), 0) AS q FROM stock_movements WHERE product_id = $1 AND location_id = $2 AND lot_id IS NOT DISTINCT FROM $3`,
      [pid, loc, lot])).rows[0]!.q);
    const o = { key: `${r.get('sku')} · ${r.get('location')}${r.get('lot') ? ` · lot ${r.get('lot')}` : ''}`, label: target.toLocaleString('fr-FR') };
    if (target === current) return { ...o, action: 'unchanged' };
    await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, created_by)
                    VALUES (app_brand(), $1, $2, $3, $4, 'adjustment', 'import Excel', app_user())`, [pid, loc, lot, target - current]);
    const delta = target - current;
    return current === 0 ? { ...o, action: 'create' }
      : { ...o, action: 'update', detail: `${current.toLocaleString('fr-FR')} → ${target.toLocaleString('fr-FR')} (${delta > 0 ? '+' : ''}${delta.toLocaleString('fr-FR')})` };
  });

  report.ok = report.errors.length === 0;
  return report;
}

// Emplacement par son code, ou par le code d'un façonnier ou d'un logisticien (créé s'il manque).
async function locationFor(db: pg.PoolClient, code: string): Promise<string> {
  if (!code) throw new Error('emplacement obligatoire');
  const loc = (await db.query<{ id: string }>('SELECT id FROM locations WHERE code = $1', [code])).rows[0];
  if (loc) return loc.id;
  const party = (await db.query<{ id: string; roles: string[] }>('SELECT id, roles::text[] AS roles FROM parties WHERE code = $1', [code])).rows[0];
  if (party?.roles.includes('subcontractor')) return subcontractorLocation(db, party.id);
  if (party?.roles.includes('logistician')) {
    return (await db.query<{ id: string }>(`INSERT INTO locations (brand_id, code, name, kind, party_id) VALUES (app_brand(), $1, $1, 'warehouse', $2) RETURNING id`,
      [code, party.id])).rows[0]!.id;
  }
  throw new Error(`emplacement inconnu : ${code}`);
}

async function activeBomState(db: pg.PoolClient, sku: string, sub: string, processing: number,
  lines: { componentSku: string; qty: number; unit: string; scrapPct: number }[]): Promise<'none' | 'same' | 'different'> {
  const pid = await productId(db, sku);
  const sid = sub ? await partyId(db, sub, 'subcontractor') : null;
  const bom = (await db.query<{ id: string; processing_cost: string }>(
    'SELECT id, processing_cost FROM boms WHERE product_id = $1 AND subcontractor_id IS NOT DISTINCT FROM $2 AND active', [pid, sid])).rows[0];
  if (!bom) return 'none';
  if (Number(bom.processing_cost) !== processing) return 'different';
  // Comparaison par article (et non par code) : un fichier aux anciens codes reconnaît la même nomenclature.
  const current = (await db.query<{ sku: string; qty: string; unit: string; scrap_pct: string }>(
    'SELECT l.component_id::text AS sku, l.qty, l.unit, l.scrap_pct FROM bom_lines l WHERE l.bom_id = $1', [bom.id])).rows;
  const key = (s: string, q: number, u: string, sc: number) => `${s}|${q}|${u}|${sc}`;
  const a = current.map((c) => key(c.sku, Number(c.qty), c.unit, Number(c.scrap_pct))).sort();
  const b: string[] = [];
  for (const l of lines) b.push(key(await productId(db, l.componentSku), l.qty, l.unit, l.scrapPct));
  b.sort();
  return a.length === b.length && a.every((x, i) => x === b[i]) ? 'same' : 'different';
}

// Date d'un classeur : numéro de série Excel, JJ/MM/AAAA ou AAAA-MM-JJ.
export function toDate(v: string, label: string): string | undefined {
  const t = v.trim();
  if (!t) return undefined;
  if (/^\d+(\.\d+)?$/.test(t)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  let m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  throw new Error(`${label} illisible : « ${t} »`);
}
