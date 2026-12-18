import pg from 'pg';
import { databaseUrl } from '../config.js';

let pool: pg.Pool | undefined;

export function getPool(url?: string): pg.Pool {
  pool ??= new pg.Pool({ connectionString: url ?? databaseUrl(), max: 10 });
  return pool;
}

export async function closePool(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

export interface Context {
  brandId?: string;
  userId?: string;
  loginEmail?: string;
}

// Toute requête métier passe par ici : une transaction avec le contexte posé (marque, utilisateur).
// Les règles d'isolation de la base font le reste ; sans contexte, aucune ligne n'est visible.
// Un interblocage ou un conflit de sérialisation annule la transaction entière : on la rejoue (3 essais au plus).
// C'est sans risque car rien n'a été écrit, et fn ne doit avoir aucun effet hors de la base.
const RETRYABLE = new Set(['40P01', '40001']);

export async function withContext<T>(ctx: Context, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(ctx, fn);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (!code || !RETRYABLE.has(code) || attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
    }
  }
}

async function once<T>(ctx: Context, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.brand_id', $1, true), set_config('app.user_id', $2, true),
              set_config('app.login_email', $3, true)`,
      [ctx.brandId ?? '', ctx.userId ?? '', ctx.loginEmail ?? ''],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
