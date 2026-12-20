import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { ADAPTERS } from '../logistics/adapters/index.js';
import { ingestFile, messageSummary, processMessage, pushPending, resolveCountLine, runConnector } from '../logistics/engine.js';
import { safeName, transportFor, transportSettings } from '../logistics/transport.js';
import { idempotent } from '../idempotency.js';
import { audit } from './sales.js';

// Logisticiens : connecteur par dépôt, correspondance des codes, fichiers échangés, rapprochement de stock.
// Réglages du connecteur : droit « paramètres ». Fichiers, écarts et rapprochements : droit « stock ».

async function warehouse(db: pg.PoolClient, code: string) {
  const l = (await db.query<{ id: string; kind: string }>('SELECT id, kind::text AS kind FROM locations WHERE code = $1', [code])).rows[0];
  if (!l) throw new HttpError(404, `Dépôt inconnu : ${code}`);
  if (l.kind !== 'warehouse') throw new HttpError(400, `${code} n'est pas un entrepôt`);
  return l.id;
}

const connectorInput = z.object({
  adapter: z.string().refine((a) => a in ADAPTERS, 'Traducteur inconnu'),
  transport: z.enum(['manual', 'folder', 'sftp']),
  settings: transportSettings.default({}),
  secretRef: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/, 'Nom de variable d’environnement : majuscules, chiffres, _').nullable().optional(),
  everyMinutes: z.number().int().min(10).max(1440).default(60),
  lotPolicy: z.enum(['erp', 'depot']).default('erp'),
  active: z.boolean().default(true),
});

export function registerLogistics(app: FastifyInstance, { ctx, need }: Guards) {
  const loc = (req: { params: unknown }) => (req.params as { location: string }).location;

  app.get('/logistics/adapters', { preHandler: need('view', 'stock', 'settings') }, async () =>
    Object.values(ADAPTERS).map((a) => ({ id: a.id, label: a.label, notes: a.notes })));

  app.get('/logistics/connectors', { preHandler: need('view', 'stock', 'settings') }, async (req) =>
    withContext(ctx(req), async (db) => (await db.query(
      `SELECT l.code AS location, l.name AS location_name, c.adapter, c.transport, c.settings, c.secret_ref, c.every_minutes, c.active, c.lot_policy,
              c.last_run_at, c.last_error,
              (SELECT COUNT(*) FROM integration_messages m WHERE m.location_id = l.id AND m.status = 'error')::int AS files_in_error,
              (SELECT COUNT(*) FROM integration_messages m WHERE m.location_id = l.id AND m.direction = 'out' AND m.status = 'queued')::int AS files_waiting
       FROM warehouse_connectors c JOIN locations l ON l.id = c.location_id ORDER BY l.code`)).rows));

  // Brancher (ou rebrancher) un dépôt sur un logisticien. Le mot de passe n'est jamais envoyé ici : on donne le nom
  // de la variable d'environnement qui le contient (coffre de l'hébergeur).
  app.put('/logistics/connectors/:location', { preHandler: need('edit', 'settings') }, async (req) => {
    const b = connectorInput.parse(req.body);
    if (b.transport === 'folder') {
      try { transportFor('folder', b.settings, null); } catch (e) { throw new HttpError(400, (e as Error).message); }
    }
    if (b.transport === 'sftp' && (!b.settings.host || !b.settings.user || !b.secretRef || !b.settings.inDir || !b.settings.outDir)) {
      throw new HttpError(400, 'SFTP : hôte, utilisateur, dossiers aller et retour, et nom de la variable du mot de passe sont obligatoires');
    }
    return withContext(ctx(req), async (db) => {
      const id = await warehouse(db, loc(req));
      const r = (await db.query<{ id: string }>(
        `INSERT INTO warehouse_connectors (brand_id, location_id, adapter, transport, settings, secret_ref, every_minutes, active, lot_policy)
         VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (brand_id, location_id) DO UPDATE SET adapter = EXCLUDED.adapter, transport = EXCLUDED.transport,
           settings = EXCLUDED.settings, secret_ref = EXCLUDED.secret_ref, every_minutes = EXCLUDED.every_minutes, active = EXCLUDED.active,
           lot_policy = EXCLUDED.lot_policy
         RETURNING id`, [id, b.adapter, b.transport, JSON.stringify(b.settings), b.secretRef ?? null, b.everyMinutes, b.active, b.lotPolicy])).rows[0]!;
      await audit(db, 'warehouse_connector', r.id, 'save', { location: loc(req), adapter: b.adapter, transport: b.transport, active: b.active, lotPolicy: b.lotPolicy });
      return { location: loc(req), ...b };
    });
  });

  // Correspondance des codes articles chez le logisticien (par dépôt).
  app.get('/logistics/connectors/:location/item-codes', { preHandler: need('view', 'stock', 'settings') }, async (req) =>
    withContext(ctx(req), async (db) => {
      const id = await warehouse(db, loc(req));
      return (await db.query(`SELECT p.sku, p.name, w.external_code FROM warehouse_item_codes w JOIN products p ON p.id = w.product_id
                              WHERE w.location_id = $1 ORDER BY p.sku`, [id])).rows;
    }));

  app.put('/logistics/connectors/:location/item-codes', { preHandler: need('edit', 'stock', 'settings') }, async (req) => {
    const b = z.object({ codes: z.array(z.object({ sku: z.string().min(1), code: z.string().trim().max(60) })).min(1).max(5000) }).parse(req.body);
    return withContext(ctx(req), async (db) => {
      const id = await warehouse(db, loc(req));
      for (const c of b.codes) {
        const p = (await db.query<{ id: string }>('SELECT id FROM products WHERE sku = $1', [c.sku])).rows[0];
        if (!p) throw new HttpError(404, `Article inconnu : ${c.sku}`);
        if (!c.code) await db.query('DELETE FROM warehouse_item_codes WHERE location_id = $1 AND product_id = $2', [id, p.id]);
        else await db.query(`INSERT INTO warehouse_item_codes (brand_id, location_id, product_id, external_code) VALUES (app_brand(), $1, $2, $3)
                             ON CONFLICT (brand_id, location_id, product_id) DO UPDATE SET external_code = EXCLUDED.external_code`, [id, p.id, c.code]);
      }
      await audit(db, 'warehouse_item_codes', id, 'save', { count: b.codes.length });
      return { saved: b.codes.length };
    });
  });

  // Passage immédiat : envoyer les ordres en attente, lire et traiter les fichiers retour.
  app.post('/logistics/connectors/:location/run', { preHandler: need('edit', 'stock') }, async (req) => {
    const id = await withContext(ctx(req), (db) => warehouse(db, loc(req)));
    return runConnector(ctx(req), id);
  });

  // Préparer les fichiers aller sans attendre le passage (en transport manuel, ils sont ensuite à télécharger).
  app.post('/logistics/connectors/:location/push', { preHandler: need('edit', 'stock', 'sales') }, async (req) => {
    const id = await withContext(ctx(req), (db) => warehouse(db, loc(req)));
    return pushPending(ctx(req), id);
  });

  // Déposer un fichier retour à la main (transport manuel, secours, essai). Même traitement qu'un fichier lu sur le serveur.
  app.post('/logistics/connectors/:location/files', { preHandler: need('edit', 'stock') }, async (req, reply) => {
    const b = z.object({ fileName: z.string().transform((n, c) => {
      try { return safeName(n); } catch (e) { c.addIssue({ code: 'custom', message: (e as Error).message }); return z.NEVER; }
    }), content: z.string().min(1).max(5_000_000) }).parse(req.body);
    const id = await withContext(ctx(req), (db) => warehouse(db, loc(req)));
    const r = await ingestFile(ctx(req), id, b.fileName, b.content);
    reply.code(r.replay ? 200 : 201);
    return r;
  });

  // Supervision : fichiers échangés, du plus récent au plus ancien, filtrables par état.
  app.get('/logistics/messages', { preHandler: need('view', 'stock') }, async (req) => {
    const q = z.object({ location: z.string().optional(), status: z.enum(['received', 'processed', 'discrepancy', 'error', 'queued', 'sent']).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return withContext(ctx(req), async (db) => (await db.query(
      `SELECT m.id, l.code AS location, m.direction, m.kind, m.file_name, m.external_ref, m.status::text AS status, m.detail, m.created_at, m.processed_at,
              (SELECT COUNT(*) FROM integration_message_items i WHERE i.message_id = m.id AND i.status = 'error')::int AS items_in_error
       FROM integration_messages m JOIN locations l ON l.id = m.location_id
       WHERE ($1::text IS NULL OR l.code = $1) AND ($2::message_status IS NULL OR m.status = $2::message_status)
       ORDER BY m.created_at DESC LIMIT $3`, [q.location ?? null, q.status ?? null, q.limit])).rows);
  });

  app.get('/logistics/messages/:id', { preHandler: need('view', 'stock') }, async (req) =>
    messageSummary(ctx(req), z.string().uuid().parse((req.params as { id: string }).id)));

  // Contenu brut d'un fichier (aller ou retour). Télécharger un fichier aller en attente le marque « envoyé » :
  // en transport manuel, c'est la personne qui le transmet au dépôt.
  app.get('/logistics/messages/:id/file', { preHandler: need('view', 'stock') }, async (req, reply) => {
    const id = z.string().uuid().parse((req.params as { id: string }).id);
    const f = await withContext(ctx(req), async (db) => {
      const m = (await db.query<{ file_name: string; content: string; direction: string; status: string }>(
        `SELECT file_name, payload->>'content' AS content, direction, status::text AS status FROM integration_messages WHERE id = $1`, [id])).rows[0];
      if (!m) throw new HttpError(404, 'Fichier inconnu');
      if (m.direction === 'out' && m.status === 'queued') {
        await db.query(`UPDATE integration_messages SET status = 'sent', processed_at = now(), detail = 'Téléchargé pour transmission au dépôt' WHERE id = $1`, [id]);
        await audit(db, 'integration_message', id, 'download');
      }
      return m;
    });
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${f.file_name}"`);
    return f.content;
  });

  // Rejouer les éléments en erreur d'un fichier reçu (après correction de la cause : correspondance d'article, BL…).
  app.post('/logistics/messages/:id/retry', { preHandler: need('edit', 'stock') }, async (req) =>
    processMessage(ctx(req), z.string().uuid().parse((req.params as { id: string }).id)));

  // Classer un élément en erreur qui ne se rejouera jamais (fichier corrigé renvoyé sous un autre nom…) : motif obligatoire.
  app.post('/logistics/messages/:id/items/:key/dismiss', { preHandler: need('edit', 'stock') }, async (req) => {
    const p = z.object({ id: z.string().uuid(), key: z.string().min(1) }).parse(req.params);
    const b = z.object({ note: z.string().trim().min(3, 'motif obligatoire') }).parse(req.body);
    await withContext(ctx(req), async (db) => {
      const r = await db.query(`UPDATE integration_message_items SET status = 'processed', detail = $3, updated_at = now()
                                WHERE message_id = $1 AND item_key = $2 AND status = 'error'`, [p.id, p.key, `Classé sans suite : ${b.note}`]);
      if (!r.rowCount) throw new HttpError(404, 'Aucun élément en erreur sous cette clé');
      await db.query(`UPDATE integration_messages SET status = (SELECT CASE WHEN bool_or(status = 'error') THEN 'error'
                        WHEN bool_or(status = 'discrepancy') THEN 'discrepancy' ELSE 'processed' END::message_status
                        FROM integration_message_items WHERE message_id = $1) WHERE id = $1`, [p.id]);
      await audit(db, 'integration_message', p.id, 'dismiss', { key: p.key, note: b.note });
    });
    return messageSummary(ctx(req), p.id);
  });

  // ---------------------------------------------------------------- Rapprochements de stock
  app.get('/stock/counts', { preHandler: need('view', 'stock') }, async (req) =>
    withContext(ctx(req), async (db) => (await db.query(
      `SELECT c.number, l.code AS location, c.as_of, c.created_at, m.file_name,
              COUNT(cl.*)::int AS lines,
              COUNT(cl.*) FILTER (WHERE cl.qty_depot <> cl.qty_erp)::int AS gaps,
              COUNT(cl.*) FILTER (WHERE cl.qty_depot <> cl.qty_erp AND cl.resolution IS NULL)::int AS open_gaps
       FROM stock_counts c JOIN locations l ON l.id = c.location_id LEFT JOIN integration_messages m ON m.id = c.message_id
       LEFT JOIN stock_count_lines cl ON cl.count_id = c.id
       GROUP BY c.id, l.code, m.file_name ORDER BY c.created_at DESC LIMIT 100`)).rows));

  app.get('/stock/counts/:number', { preHandler: need('view', 'stock') }, async (req) =>
    withContext(ctx(req), async (db) => {
      const number = (req.params as { number: string }).number;
      const c = (await db.query(`SELECT c.id, c.number, l.code AS location, c.as_of, c.created_at FROM stock_counts c
                                 JOIN locations l ON l.id = c.location_id WHERE c.number = $1`, [number])).rows[0];
      if (!c) throw new HttpError(404, `Rapprochement inconnu : ${number}`);
      const lines = (await db.query(
        `SELECT cl.id, p.sku, p.name, cl.external_code, COALESCE(lo.code, cl.lot_code) AS lot, cl.qty_depot, cl.qty_erp,
                cl.qty_depot - cl.qty_erp AS gap, cl.qty_pending, cl.resolution, cl.note, cl.resolved_at
         FROM stock_count_lines cl LEFT JOIN products p ON p.id = cl.product_id LEFT JOIN lots lo ON lo.id = cl.lot_id
         WHERE cl.count_id = $1 ORDER BY (cl.qty_depot = cl.qty_erp), p.sku NULLS FIRST, cl.external_code, lot`, [c.id])).rows
        .map((l) => ({ ...l, qty_depot: Number(l.qty_depot), qty_erp: Number(l.qty_erp), gap: Number(l.gap), qty_pending: Number(l.qty_pending) }));
      const { id: _id, ...head } = c;
      return { ...head, lines };
    }));

  app.post('/stock/counts/:number/lines/:lineId/resolve', { preHandler: need('edit', 'stock') }, async (req, reply) => {
    const p = z.object({ number: z.string(), lineId: z.string().uuid() }).parse(req.params);
    const b = z.object({ action: z.enum(['align', 'keep']), note: z.string().max(400).optional() }).parse(req.body);
    return idempotent(req, reply, ctx(req), 200, async (db) => {
      await resolveCountLine(db, p.number, p.lineId, b.action, b.note ?? null);
      return { ok: true };
    });
  });
}
