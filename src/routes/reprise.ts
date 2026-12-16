// Paramètres > Reprise BC : lancer la copie Business Central depuis l'écran, sans terminal.
// Réservé aux comptes listés dans REPRISE_ADMINS (e-mails séparés par des virgules) et seulement si BC_MIRROR_URL est posé :
// les données de BC appartiennent à LSDS, aucune autre marque de l'outil ne doit pouvoir les tirer.
// La reprise va toujours dans la marque « LSDS (reprise BC) », créée au premier passage et rattachée au compte qui la lance.
// Une seule reprise à la fois ; l'état (et le dernier rapport) vit en mémoire du serveur.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { parseBomsFile, type BomsFile } from '../migration/bc/boms-file.js';
import { parseOpenEntries, type OpenEntriesFile } from '../migration/bc/open-entries.js';
import { REPRISE_BRAND, runReprise, type RepriseResult } from '../migration/bc/run.js';

interface Job {
  mode: 'dry_run' | 'load';
  by: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  result?: Omit<RepriseResult, 'xlsx'>;
  xlsx?: Buffer;
  /** Le fichier d'écritures ouvertes utilisé (null = stock non ventilé). */
  fileId: string | null;
  /** Le classeur des nomenclatures BC utilisé (null = nomenclatures déduites des OF). */
  bomsId: string | null;
}
let job: Job | null = null;
// Dernier export « écritures article ouvertes » déposé. En mémoire : à redéposer après un redémarrage du serveur.
let file: (OpenEntriesFile & { id: string; name: string; by: string; at: string }) | null = null;
// Dernier classeur des nomenclatures de production BC déposé (même règle : en mémoire).
let bomsFile: (BomsFile & { id: string; name: string; by: string; at: string }) | null = null;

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
    mode: j.mode, by: j.by, withFile: !!j.fileId, fileChanged: j.fileId !== (file?.id ?? null),
    withBoms: !!j.bomsId, bomsChanged: j.bomsId !== (bomsFile?.id ?? null), startedAt: j.startedAt, finishedAt: j.finishedAt ?? null, running: !j.finishedAt, error: j.error ?? null,
    ...(j.result ? { controls: j.result.run.controls, counts: j.result.run.counts, issues: j.result.run.issues,
      extracted: j.result.extracted, markdown: j.result.markdown, allOk: j.result.run.controls.every((c) => c.ok) } : {}),
  };

  const fileView = () => file && {
    name: file.name, by: file.by, at: file.at, rows: file.rows, lines: file.entries.length, skipped: file.skipped,
    items: new Set(file.entries.map((e) => e.item)).size, withLot: file.entries.filter((e) => e.lot).length,
    locations: new Set(file.entries.map((e) => e.location)).size, hasExpiry: file.hasExpiry,
  };

  const bomsView = () => bomsFile && {
    name: bomsFile.name, by: bomsFile.by, at: bomsFile.at, boms: bomsFile.boms, lines: bomsFile.lines.length,
    links: bomsFile.links.length, orphans: ((used) => [...new Set(bomsFile.lines.map((l) => l.bom))].filter((b) => !used.has(b)).length)(new Set(bomsFile.links.map((k) => k.bom))),
    skipped: bomsFile.skipped,
  };

  app.get('/reprise-bc', { preHandler: auth }, async (req, reply) => {
    if (!(await guard(req))) return reply.code(404).send({ error: 'Introuvable' });
    return { brand: REPRISE_BRAND, job: view(job), file: fileView(), boms: bomsView() };
  });

  // Dépôt de l'export Excel « Écritures comptables article » filtré sur Ouvert = Oui (corps = le fichier .xlsx).
  app.post('/reprise-bc/open-entries', { preHandler: auth }, async (req, reply) => {
    const email = await guard(req);
    if (!email) return reply.code(404).send({ error: 'Introuvable' });
    if (job && !job.finishedAt) return reply.code(409).send({ error: 'Une reprise est en cours : attendez sa fin.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: 'Envoyez le fichier Excel.' });
    let parsed: OpenEntriesFile;
    try { parsed = parseOpenEntries(req.body); } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Fichier illisible.' });
    }
    if (!parsed.entries.length) return reply.code(400).send({ error: 'Aucune ligne ouverte avec une quantité restante dans ce fichier.' });
    const name = z.object({ name: z.string().max(200).default('ecritures-article.xlsx') }).parse(req.query).name;
    file = { ...parsed, id: randomUUID(), name, by: email, at: new Date().toISOString() };
    return { file: fileView() };
  });

  app.delete('/reprise-bc/open-entries', { preHandler: auth }, async (req, reply) => {
    if (!(await guard(req))) return reply.code(404).send({ error: 'Introuvable' });
    if (job && !job.finishedAt) return reply.code(409).send({ error: 'Une reprise est en cours : attendez sa fin.' });
    file = null;
    return { file: null };
  });

  // Dépôt du classeur des nomenclatures de production BC (lignes + lien article → nomenclature).
  app.post('/reprise-bc/boms', { preHandler: auth }, async (req, reply) => {
    const email = await guard(req);
    if (!email) return reply.code(404).send({ error: 'Introuvable' });
    if (job && !job.finishedAt) return reply.code(409).send({ error: 'Une reprise est en cours : attendez sa fin.' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: 'Envoyez le fichier Excel.' });
    let parsed: BomsFile;
    try { parsed = parseBomsFile(req.body); } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : 'Fichier illisible.' });
    }
    if (!parsed.lines.length || !parsed.links.length) return reply.code(400).send({ error: 'Aucune ligne de nomenclature rattachée à un article dans ce fichier.' });
    const name = z.object({ name: z.string().max(200).default('nomenclatures.xlsx') }).parse(req.query).name;
    bomsFile = { ...parsed, id: randomUUID(), name, by: email, at: new Date().toISOString() };
    return { boms: bomsView() };
  });

  app.delete('/reprise-bc/boms', { preHandler: auth }, async (req, reply) => {
    if (!(await guard(req))) return reply.code(404).send({ error: 'Introuvable' });
    if (job && !job.finishedAt) return reply.code(409).send({ error: 'Une reprise est en cours : attendez sa fin.' });
    bomsFile = null;
    return { boms: null };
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
    // Le chargement doit utiliser exactement le fichier contrôlé par l'essai à blanc.
    if (mode === 'load' && job!.fileId !== (file?.id ?? null)) {
      return reply.code(409).send({ error: "Le fichier des écritures a changé depuis l'essai à blanc : relancez un essai à blanc." });
    }
    if (mode === 'load' && job!.bomsId !== (bomsFile?.id ?? null)) {
      return reply.code(409).send({ error: "Le fichier des nomenclatures a changé depuis l'essai à blanc : relancez un essai à blanc." });
    }
    const current: Job = { mode, by: email, startedAt: new Date().toISOString(), fileId: file?.id ?? null, bomsId: bomsFile?.id ?? null };
    job = current;
    runReprise({ url: process.env.BC_MIRROR_URL, slug: REPRISE_BRAND.slug, owner: email, create: REPRISE_BRAND.name, mode,
      openEntries: file?.entries, bcBoms: bomsFile ? { lines: bomsFile.lines, links: bomsFile.links } : undefined })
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
export function resetRepriseJob() { job = null; file = null; bomsFile = null; }
/** Pour les tests : attend la fin de la reprise en cours. */
export async function waitReprise() { while (job && !job.finishedAt) await new Promise((r) => setTimeout(r, 20)); }
