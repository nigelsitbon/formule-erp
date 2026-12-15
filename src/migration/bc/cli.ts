// Reprise Business Central en ligne de commande.
//
//   Essai à blanc (rien n'est gardé sauf le rapport et les anomalies) :
//     node dist/migration/bc/cli.js --brand lsds-reprise --owner nom@domaine --create "LSDS (reprise BC)"
//   Chargement :
//     node dist/migration/bc/cli.js --brand lsds-reprise --owner nom@domaine --load
//
// Source : BC_MIRROR_URL (base du miroir BC Explorer, compte en lecture seule) ou --from fichier.json (extraction gardée).
// --save fichier.json garde l'extraction brute ; --out dossier écrit rapport.md et reprise.xlsx ; --as-of AAAA-MM-JJ fixe la date.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closePool } from '../../db/pool.js';
import { runReprise } from './run.js';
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

async function main() {
  const a = args(process.argv.slice(2));
  const slug = typeof a.brand === 'string' ? a.brand : undefined;
  const owner = typeof a.owner === 'string' ? a.owner : process.env.REPRISE_OWNER;
  if (!slug || !owner) throw new Error('Usage : --brand <slug> --owner <e-mail> [--create "Nom"] [--load] [--from x.json] [--save x.json] [--out dossier]');

  const raw = typeof a.from === 'string' ? JSON.parse(readFileSync(a.from, 'utf8')) as RawDataset : undefined;
  if (typeof a.save === 'string' && !raw) {
    const { readBcMirror } = await import('./source.js');
    writeFileSync(a.save, JSON.stringify(await readBcMirror(process.env.BC_MIRROR_URL ?? '', { asOf: typeof a['as-of'] === 'string' ? a['as-of'] : undefined })));
  }
  const res = await runReprise({ url: process.env.BC_MIRROR_URL, raw, slug, owner, create: typeof a.create === 'string' ? a.create : undefined,
    mode: a.load ? 'load' : 'dry_run', recode: !!a.recode, asOf: typeof a['as-of'] === 'string' ? a['as-of'] : undefined });
  const run = res.run;
  console.log(`Extraction : ${Object.entries(res.extracted).map(([k, v]) => `${v} ${k}`).join(', ')}.`);
  if (res.brandCreated) console.log(`Marque « ${slug} » créée.`);
  if (typeof a.out === 'string') {
    mkdirSync(a.out, { recursive: true });
    writeFileSync(join(a.out, 'rapport.md'), res.markdown);
    writeFileSync(join(a.out, 'reprise.xlsx'), res.xlsx);
    console.log(`Rapport écrit dans ${a.out}`);
  }
  console.log(res.markdown);
  if (!run.controls.every((c) => c.ok)) process.exitCode = 2;
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => closePool());
