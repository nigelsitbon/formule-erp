import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyHelmet from '@fastify/helmet';
import type pg from 'pg';

// Réglages de sécurité des connexions, en un seul endroit pour la relecture.
export const SECURITY = {
  cookieName: 'formule_session',
  sessionHours: 12,          // durée maximale d'une session (une journée de travail)
  idleMinutes: 240,          // coupée après 4 h sans activité
  touchEveryMinutes: 5,      // on n'écrit last_seen_at qu'au plus toutes les 5 min
  maxFailedLogins: 5,        // au-delà, le compte est verrouillé
  lockMinutes: 15,           // durée du premier verrouillage, doublée à chaque nouvel échec
  minPasswordLength: 12,
  csrfHeader: 'x-requested-with',
} as const;

export interface SecurityOptions {
  secureCookies: boolean;    // cookie réservé au HTTPS (production)
  rateLimit: boolean;        // désactivable pour les tests
}

export function registerSecurity(app: FastifyInstance, opts: SecurityOptions) {
  app.register(fastifyCookie);
  app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],   // styles en ligne de React
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    strictTransportSecurity: opts.secureCookies ? { maxAge: 31536000, includeSubDomains: true } : false,
  });
  if (opts.rateLimit) {
    // Limite par adresse IP et par minute : générale, et plus basse sur la connexion et l'inscription.
    // Compteurs en mémoire : suffisant pour un conteneur ; à passer en base si l'app tourne sur plusieurs.
    const general = windowCounter(600, 60_000);
    const sensitive = windowCounter(10, 60_000);
    app.addHook('onRequest', async (req, reply) => {
      const path = req.url.split('?')[0];
      const strict = req.method === 'POST' && (path === '/login' || path === '/signup');
      if (!(strict ? sensitive : general)(req.ip)) {
        return reply.code(429).send({ error: 'Trop de tentatives. Réessayez dans une minute.' });
      }
    });
  }
}

// Compteur à fenêtre fixe : vrai tant que la clé n'a pas dépassé max appels dans la fenêtre.
function windowCounter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; until: number }>();
  return (key: string): boolean => {
    const now = Date.now();
    if (hits.size > 50_000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    const h = hits.get(key);
    if (!h || h.until < now) { hits.set(key, { count: 1, until: now + windowMs }); return true; }
    h.count += 1;
    return h.count <= max;
  };
}

export function setSessionCookie(reply: FastifyReply, token: string, secure: boolean) {
  reply.setCookie(SECURITY.cookieName, token, {
    httpOnly: true, secure, sameSite: 'strict', path: '/', maxAge: SECURITY.sessionHours * 3600,
  });
}

export function clearSessionCookie(reply: FastifyReply, secure: boolean) {
  reply.clearCookie(SECURITY.cookieName, { httpOnly: true, secure, sameSite: 'strict', path: '/' });
}

// Jeton : en-tête Authorization (clients API, tests) ou cookie HttpOnly (navigateur).
export function readToken(req: FastifyRequest): { token: string; viaCookie: boolean } | null {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return { token: h.slice(7), viaCookie: false };
  const c = req.cookies?.[SECURITY.cookieName];
  return c ? { token: c, viaCookie: true } : null;
}

// Protection contre les requêtes forgées depuis un autre site : avec le cookie, toute écriture doit
// porter un en-tête que seul notre propre code peut ajouter (un autre site déclencherait un preflight refusé).
export function csrfOk(req: FastifyRequest, viaCookie: boolean): boolean {
  if (!viaCookie || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  return req.headers[SECURITY.csrfHeader] === 'formule';
}

export function clientInfo(req: FastifyRequest) {
  return { ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) };
}

export async function createSession(db: pg.PoolClient, userId: string, brandId: string, req: FastifyRequest): Promise<string> {
  const { ip, userAgent } = clientInfo(req);
  const r = await db.query<{ id: string }>(
    `INSERT INTO auth_sessions (user_id, brand_id, expires_at, ip, user_agent)
     VALUES ($1, $2, now() + make_interval(hours => $3), $4, $5) RETURNING id`,
    [userId, brandId, SECURITY.sessionHours, ip, userAgent]);
  return r.rows[0]!.id;
}

// Vrai si la session existe, n'est ni coupée, ni expirée, ni inactive trop longtemps. Met à jour l'activité.
export async function checkSession(db: pg.PoolClient, sessionId: string, userId: string): Promise<boolean> {
  const r = await db.query<{ stale: boolean }>(
    `SELECT last_seen_at < now() - make_interval(mins => $3) AS stale FROM auth_sessions
     WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()
       AND last_seen_at > now() - make_interval(mins => $4)`,
    [sessionId, userId, SECURITY.touchEveryMinutes, SECURITY.idleMinutes]);
  if (!r.rowCount) return false;
  if (r.rows[0]!.stale) await db.query('UPDATE auth_sessions SET last_seen_at = now() WHERE id = $1', [sessionId]);
  return true;
}

export async function logAuthEvent(
  db: pg.PoolClient, kind: 'login' | 'login_failed' | 'locked' | 'logout' | 'revoked',
  req: FastifyRequest, userId: string | null, email: string | null,
) {
  const { ip, userAgent } = clientInfo(req);
  await db.query('INSERT INTO auth_events (user_id, email, kind, ip, user_agent) VALUES ($1, $2, $3, $4, $5)',
    [userId, email, kind, ip, userAgent]);
}
