// Paramètres > Reprise BC : lancer la copie Business Central depuis l'écran, sans terminal.
// Réservé aux comptes listés dans REPRISE_ADMINS (e-mails séparés par des virgules) et seulement si BC_MIRROR_URL est posé :
// les données de BC appartiennent à LSDS, aucune autre marque de l'outil ne doit pouvoir les tirer.
// La reprise va toujours dans la marque « LSDS (reprise BC) », créée au premier passage et rattachée au compte qui la lance.
// Une seule reprise à la fois ; l'état (et le dernier rapport) vit en mémoire du serveur.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { REPRISE_BRAND, runReprise, type RepriseResult } from '../migration/bc/run.js';

interface Job {
  mode: 'dry_run' | 'load';
  by: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  result?: Omit<RepriseResult, 'xlsx'>;
  xlsx?: Buffer;
}
let job: Job | null = null;

const admins = () => (process.env.REPRISE_ADMINS ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
export const repriseAvailable = (email: string) => !!process.env.BC_MIRROR_URL && admins().includes(email.toLowerCase());

export function registerReprise(app: FastifyInstance, { auth, ctx }: Guards) {
  const emailOf = (req: FastifyRequest) => withContext(ctx(req), async (db) =>
    (await db.query<{ email: string }>('SELECT email FROM users WHERE id = app_user()')).rows[0]!.email);
  const guard = async (req: FastifyRequest) => {
    const email = await emailOf(req);
    return repriseAvailable(email) ? email : null;
  };
  const view = (j: Job | null) => j && {
    mode: j.mode, by: j.by, startedAt: j.startedAt, finishedAt: j.finishedAt ?? null, running: !j.finishedAt, error: j.error ?? null,
    ...(j.result ? { controls: j.result.run.controls, counts: j.result.run.counts, issues: j.result.run.issues,
      extracted: j.result.extracted, markdown: j.result.markdown, allOk: j.result.run.controls.every((c) => c.ok) } : {}),
  };

  app.get('/reprise-bc', { preHandler: auth }, async (req, reply) => {
    if (!(await guard(req))) return reply.code(404).send({ error: 'Introuvable' });
    return { brand: REPRISE_BRAND, job: view(job) };
  });

  app.post('/reprise-bc/run', { preHandler: auth }, async (req, reply) => {
    const email = await guard(req);
    if (!email) return reply.code(404).send({ error: 'Introuvable' });
    const { mode } = z.object({ mode: z.enum(['dry_run', 'load']) }).parse(req.body);
    if (job && !job.finishedAt) return reply.code(409).send({ error: 'Une reprise est déjà en cours.' });
    // Un chargement réel n'est permis qu'après un essai à blanc réussi.
    if (mode === 'load' && !(job?.mode === 'dry_run' && job.result?.run.controls.every((c) => c.ok))) {
      return reply.code(409).send({ error: "Lancez d'abord un essai à blanc dont tous les contrôles sont justes." });
    }
    const current: Job = { mode, by: email, startedAt: new Date().toISOString() };
    job = current;
    runReprise({ url: process.env.BC_MIRROR_URL, slug: REPRISE_BRAND.slug, owner: email, create: REPRISE_BRAND.name, mode })
      .then(({ xlsx, ...result }) => { current.result = result; current.xlsx = xlsx; })
      .catch((e) => { current.error = e instanceof Error ? e.message : String(e); })
      .finally(() => { current.finishedAt = new Date().toISOString(); });
    return reply.code(202).send({ job: view(current) });
  });

  app.get('/reprise-bc/anomalies.xlsx', { preHandler: auth }, async (req, reply) => {
    if (!(await guard(req)) || !job?.xlsx) return reply.code(404).send({ error: 'Introuvable' });
    return reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="reprise-bc-${job.startedAt.slice(0, 10)}.xlsx"`).send(job.xlsx);
  });
}

/** Pour les tests : oublie la dernière reprise. */
export function resetRepriseJob() { job = null; }
/** Pour les tests : attend la fin de la reprise en cours. */
export async function waitReprise() { while (job && !job.finishedAt) await new Promise((r) => setTimeout(r, 20)); }
