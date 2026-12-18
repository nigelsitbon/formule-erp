import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withContext, type Context } from './db/pool.js';
import { HttpError } from './errors.js';

// Idempotence des opérations qui créent de l'argent ou du stock (acompte, paiement, facture, BL, confirmation, avoir, ajustement).
//
// Le client envoie un en-tête Idempotency-Key (un identifiant tiré au hasard par action : clic, ligne de fichier logisticien).
// La clé est insérée DANS la transaction de l'opération :
//  - première fois : l'opération s'exécute, sa réponse est gardée avec la clé, le tout validé ensemble ;
//  - même clé rejouée : on renvoie la réponse gardée, rien n'est refait (en-tête Idempotent-Replay: true) ;
//  - deux envois simultanés : le second attend que le premier valide (clé primaire), puis rejoue sa réponse ;
//  - l'opération échoue : la clé est annulée avec elle, on peut réessayer avec la même clé ;
//  - même clé, autre contenu : refus 422 (erreur du client, pas un rejeu).
// Sans en-tête, l'opération s'exécute normalement.
export async function idempotent<T>(req: FastifyRequest, reply: FastifyReply, ctx: Context, status: number,
  fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const raw = req.headers['idempotency-key'];
  const key = Array.isArray(raw) ? raw[0] : raw;
  if (!key) {
    const out = await withContext(ctx, fn);
    reply.code(status);
    return out;
  }
  if (key.length < 8 || key.length > 200) throw new HttpError(400, 'Idempotency-Key : 8 à 200 caractères');
  const hash = createHash('sha256').update(`${req.method} ${req.url}\n${JSON.stringify(req.body ?? null)}`).digest('hex');
  const res = await withContext(ctx, async (db) => {
    const inserted = await db.query(
      `INSERT INTO idempotency_keys (brand_id, key, user_id, request_hash) VALUES (app_brand(), $1, app_user(), $2)
       ON CONFLICT (brand_id, key) DO NOTHING RETURNING key`, [key, hash]);
    if (!inserted.rowCount) {
      const prev = (await db.query<{ request_hash: string; status: number; response: T }>(
        'SELECT request_hash, status, response FROM idempotency_keys WHERE key = $1', [key])).rows[0]!;
      if (prev.request_hash !== hash) throw new HttpError(422, 'Cette clé d\'idempotence a déjà servi pour une autre demande');
      return { replay: true, status: prev.status, body: prev.response };
    }
    const body = await fn(db);
    await db.query('UPDATE idempotency_keys SET status = $2, response = $3 WHERE key = $1', [key, status, JSON.stringify(body ?? null)]);
    return { replay: false, status, body };
  });
  if (res.replay) reply.header('idempotent-replay', 'true');
  reply.code(res.status);
  return res.body;
}
