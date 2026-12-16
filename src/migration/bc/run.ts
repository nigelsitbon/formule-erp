// Lancement d'une reprise BC, partagé par la ligne de commande et l'écran Paramètres > Reprise BC.
import { randomUUID } from 'node:crypto';
import { withContext } from '../../db/pool.js';
import { clean } from './clean.js';
import { loadClean, type RunReport } from './load.js';
import { markdownReport, workbook } from './report.js';
import { readBcMirror } from './source.js';
import type { RawBcBoms, RawDataset, RawOpenEntry } from './types.js';

export const REPRISE_BRAND = { slug: 'lsds-reprise', name: 'LSDS (reprise BC)' };

/** La marque cible, rattachée au compte qui lance la reprise ; créée au premier passage si `create` est donné. */
export async function brandFor(slug: string, owner: string, create: string | undefined) {
  const user = await withContext({ loginEmail: owner.toLowerCase() }, async (db) =>
    (await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [owner.toLowerCase()])).rows[0]);
  if (!user) throw new Error(`Aucun compte pour ${owner} : créez-le d'abord dans l'outil.`);
  const found = await withContext({ userId: user.id }, async (db) =>
    (await db.query<{ id: string }>(
      'SELECT b.id FROM brands b JOIN memberships m ON m.brand_id = b.id WHERE b.slug = $1 AND m.user_id = $2', [slug, user.id])).rows[0]);
  if (found) return { brandId: found.id, userId: user.id, created: false };
  if (!create) throw new Error(`Marque « ${slug} » introuvable pour ${owner} : ajoutez --create "Nom de la marque".`);
  const brandId = randomUUID();
  await withContext({ brandId, userId: user.id }, async (db) => {
    // Le nom court est unique : s'il est pris, c'est que la marque existe et que ce compte n'en est pas membre (elle lui est invisible).
    await db.query('INSERT INTO brands (id, name, slug) VALUES ($1, $2, $3)', [brandId, create, slug]).catch((e: { code?: string }) => {
      if (e.code === '23505') throw new Error(`La marque « ${slug} » existe déjà mais ${owner} n'en est pas membre : demandez à sa direction de vous y ajouter.`);
      throw e;
    });
    await db.query(`INSERT INTO memberships (brand_id, user_id, roles) VALUES ($1, $2, '{direction}')`, [brandId, user.id]);
    await db.query('SELECT seed_default_permissions($1)', [brandId]);
    await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action) VALUES ($1, $2, 'brand', $1, 'create_for_migration')`, [brandId, user.id]);
  });
  return { brandId, userId: user.id, created: true };
}

export interface RepriseResult { run: RunReport; markdown: string; xlsx: Buffer; extracted: Record<string, number>; brandCreated: boolean }

export async function runReprise(opts: {
  url?: string; raw?: RawDataset; slug: string; owner: string; create?: string; mode: 'dry_run' | 'load'; recode?: boolean; asOf?: string;
  /** Écritures article ouvertes (export Excel BC) : ventilent le stock par dépôt et par lot. */
  openEntries?: RawOpenEntry[];
  /** Nomenclatures de production BC (classeur Excel) : remplacent celles déduites des OF. */
  bcBoms?: RawBcBoms;
}): Promise<RepriseResult> {
  let raw = opts.raw;
  if (!raw) {
    if (!opts.url) throw new Error('BC_MIRROR_URL manquant (adresse de la base du miroir BC Explorer).');
    raw = await readBcMirror(opts.url, { asOf: opts.asOf });
  }
  if (opts.asOf) raw.extractedAt = opts.asOf;
  if (opts.openEntries) raw.openEntries = opts.openEntries;
  if (opts.bcBoms) raw.bcBoms = opts.bcBoms;
  const data = clean(raw);
  const target = await brandFor(opts.slug, opts.owner, opts.create);
  const run = await withContext(target, (db) => loadClean(db, raw!, data, { mode: opts.mode, recode: !!opts.recode }));
  return {
    run, markdown: markdownReport(raw, data, run), xlsx: workbook(data), brandCreated: target.created,
    extracted: { articles: raw.items.length, lignes_of: raw.ofLines.length, clients: raw.customers.length,
      fournisseurs: raw.vendors.length, emplacements: raw.locations.length,
      ...(raw.bcBoms ? { lignes_nomenclature_bc: raw.bcBoms.lines.length } : {}) },
  };
}
