// Reprise Business Central en ligne de commande.
//
//   Essai à blanc (rien n'est gardé sauf le rapport et les anomalies) :
//     node dist/migration/bc/cli.js --brand lsds-reprise --owner nom@domaine --create "LSDS (reprise BC)"
//   Chargement :
//     node dist/migration/bc/cli.js --brand lsds-reprise --owner nom@domaine --load
//
// Source : BC_MIRROR_URL (base du miroir BC Explorer, compte en lecture seule) ou --from fichier.json (extraction gardée).
// --save fichier.json garde l'extraction brute ; --out dossier écrit rapport.md et reprise.xlsx ; --as-of AAAA-MM-JJ fixe la date.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closePool, withContext } from '../../db/pool.js';
import { clean } from './clean.js';
import { loadClean } from './load.js';
import { markdownReport, workbook } from './report.js';
import { readBcMirror } from './source.js';
import type { RawDataset } from './types.js';

function args(argv: string[]) {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    out[a.slice(2)] = next && !next.startsWith('--') ? (i++, next) : true;
  }
  return out;
}

async function brandFor(slug: string, owner: string, create: string | undefined) {
  const user = await withContext({ loginEmail: owner.toLowerCase() }, async (db) =>
    (await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [owner.toLowerCase()])).rows[0]);
  if (!user) throw new Error(`Aucun compte pour ${owner} : créez-le d'abord dans l'outil.`);
  const found = await withContext({ userId: user.id }, async (db) =>
    (await db.query<{ id: string }>(
      'SELECT b.id FROM brands b JOIN memberships m ON m.brand_id = b.id WHERE b.slug = $1 AND m.user_id = $2', [slug, user.id])).rows[0]);
  if (found) return { brandId: found.id, userId: user.id };
  if (!create) throw new Error(`Marque « ${slug} » introuvable pour ${owner} : ajoutez --create "Nom de la marque".`);
  const brandId = randomUUID();
  await withContext({ brandId, userId: user.id }, async (db) => {
    await db.query('INSERT INTO brands (id, name, slug) VALUES ($1, $2, $3)', [brandId, create, slug]);
    await db.query(`INSERT INTO memberships (brand_id, user_id, roles) VALUES ($1, $2, '{direction}')`, [brandId, user.id]);
    await db.query('SELECT seed_default_permissions($1)', [brandId]);
    await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action) VALUES ($1, $2, 'brand', $1, 'create_for_migration')`, [brandId, user.id]);
  });
  console.log(`Marque « ${create} » créée (${slug}).`);
  return { brandId, userId: user.id };
}

async function main() {
  const a = args(process.argv.slice(2));
  const slug = typeof a.brand === 'string' ? a.brand : undefined;
  const owner = typeof a.owner === 'string' ? a.owner : process.env.REPRISE_OWNER;
  if (!slug || !owner) throw new Error('Usage : --brand <slug> --owner <e-mail> [--create "Nom"] [--load] [--from x.json] [--save x.json] [--out dossier]');

  let raw: RawDataset;
  if (typeof a.from === 'string') raw = JSON.parse(readFileSync(a.from, 'utf8')) as RawDataset;
  else {
    const url = process.env.BC_MIRROR_URL;
    if (!url) throw new Error('BC_MIRROR_URL manquant (base du miroir BC Explorer, compte en lecture seule).');
    raw = await readBcMirror(url, { asOf: typeof a['as-of'] === 'string' ? a['as-of'] : undefined });
  }
  if (typeof a['as-of'] === 'string') raw.extractedAt = a['as-of'];
  if (typeof a.save === 'string') writeFileSync(a.save, JSON.stringify(raw));
  console.log(`Extraction : ${raw.items.length} articles, ${raw.ofLines.length} lignes d'OF, ${raw.customers.length} clients, ${raw.vendors.length} fournisseurs, ${raw.locations.length} emplacements.`);

  const data = clean(raw);
  const ctx = await brandFor(slug, owner, typeof a.create === 'string' ? a.create : undefined);
  const run = await withContext(ctx, (db) => loadClean(db, raw, data, { mode: a.load ? 'load' : 'dry_run', recode: !!a.recode }));

  const md = markdownReport(raw, data, run);
  if (typeof a.out === 'string') {
    mkdirSync(a.out, { recursive: true });
    writeFileSync(join(a.out, 'rapport.md'), md);
    writeFileSync(join(a.out, 'reprise.xlsx'), workbook(data));
    console.log(`Rapport écrit dans ${a.out}`);
  }
  console.log(md);
  if (!run.controls.every((c) => c.ok)) process.exitCode = 2;
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => closePool());
