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
export async function withContext<T>(ctx: Context, fn: (db: pg.PoolClient) => Promise<T>): Promise<T> {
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
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
