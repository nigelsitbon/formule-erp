import type { FastifyInstance } from 'fastify';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { importCatalogue, type ImportReport } from '../import/catalogue.js';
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

  app.post('/import/catalogue', { preHandler: need('edit', 'settings') }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'Envoyez le classeur .xlsx en corps de requête');
    let sheets;
    try {
      sheets = readXlsx(new Uint8Array(req.body));
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? e.message : 'Classeur illisible');
    }
    const dryRun = (req.query as { dryRun?: string }).dryRun === 'true';
    try {
      const report = await withContext(ctx(req), async (db) => {
        const r = await importCatalogue(db, sheets);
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
