import type { FastifyInstance } from 'fastify';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { z } from 'zod';
import { analyzeWorkbook, importCatalogue, SPECS, type ImportReport, type Mapping } from '../import/catalogue.js';
import { readXlsx } from '../import/xlsx.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

class Rollback extends Error {
  constructor(public report: ImportReport) { super('rollback'); }
}

// POST /import/catalogue avec le fichier .xlsx en corps de requête.
// ?dryRun=true : on vérifie tout et on renvoie le rapport sans rien enregistrer.
// Une seule ligne en erreur et rien n'est enregistré : le rapport indique la feuille et la ligne.
export function registerImports(app: FastifyInstance, { ctx, need }: Guards) {
  app.addContentTypeParser([XLSX, 'application/octet-stream'], { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 },
    (_req, body, done) => done(null, body));

  const workbook = (body: unknown) => {
    if (!Buffer.isBuffer(body)) throw new HttpError(415, 'Envoyez le classeur .xlsx en corps de requête');
    try {
      return readXlsx(new Uint8Array(body));
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : 'Classeur illisible');
    }
  };

  // Première étape : on lit le classeur et on propose la correspondance entre ses colonnes et nos champs.
  app.post('/import/catalogue/analyze', { preHandler: need('edit', 'settings') }, async (req) => analyzeWorkbook(workbook(req.body)));

  // ?mapping=<JSON> : la correspondance choisie à l'écran. Sans elle, on applique la proposition automatique.
  const mappingSchema = z.record(z.string(), z.object({
    sheet: z.string().nullable(),
    columns: z.record(z.string(), z.number().int().min(0).nullable()),
  }));
  const parseMapping = (raw: string | undefined): Mapping | undefined => {
    if (!raw) return undefined;
    let m: Mapping;
    try { m = mappingSchema.parse(JSON.parse(raw)); } catch { throw new HttpError(400, 'Correspondance des colonnes illisible'); }
    for (const spec of SPECS) {
      const e = m[spec.key];
      if (!e?.sheet) continue;
      const missing = spec.fields.filter((f) => f.required && (e.columns[f.key] === null || e.columns[f.key] === undefined));
      if (missing.length) throw new HttpError(400, `${spec.label} : choisissez la colonne pour ${missing.map((f) => f.label).join(', ')}`);
    }
    return m;
  };

  app.post('/import/catalogue', { preHandler: need('edit', 'settings') }, async (req, reply) => {
    const sheets = workbook(req.body);
    const q = req.query as { dryRun?: string; mapping?: string; recode?: string };
    const dryRun = q.dryRun === 'true';
    const mapping = parseMapping(q.mapping);
    if (mapping) {
      for (const e of Object.values(mapping)) if (e.sheet && !sheets[e.sheet]) throw new HttpError(400, `Feuille introuvable : ${e.sheet}`);
    }
    try {
      const report = await withContext(ctx(req), async (db) => {
        const r = await importCatalogue(db, sheets, mapping ?? undefined, { recode: q.recode === 'true' });
        if (!r.ok || dryRun) throw new Rollback(r);
        await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, action, data) VALUES (app_brand(), app_user(), 'import', 'catalogue', $1)`,
          [JSON.stringify(r.counts)]);
        return r;
      });
      return reply.code(201).send({ ...report, saved: true });
    } catch (e) {
      if (e instanceof Rollback) return reply.code(e.report.ok ? 200 : 422).send({ ...e.report, saved: false });
      throw e;
    }
  });
}
