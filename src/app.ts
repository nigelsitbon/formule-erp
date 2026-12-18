import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyJwt from '@fastify/jwt';
import { z } from 'zod';
import { hashPassword, verifyPassword } from './auth.js';
import {
  SECURITY, checkSession, clearSessionCookie, createSession, csrfOk, logAuthEvent, readToken,
  registerSecurity, setSessionCookie,
} from './security.js';
import { HttpError } from './errors.js';
import { allows, loadAccess, menusFor, type Domain, type Permissions } from './permissions.js';
import { getPool, withContext } from './db/pool.js';
import { registerCatalogue } from './routes/catalogue.js';
import { registerProduction } from './routes/production.js';
import { registerImports } from './routes/imports.js';
import { registerSettings } from './routes/settings.js';
import { registerBoms } from './routes/boms.js';
import { KINDS, loadSettings, nextCode, saveSettings } from './brand-settings.js';
import { registerSales } from './routes/sales.js';
import { registerFulfilment } from './routes/fulfilment.js';
import { registerPurchasing } from './routes/purchasing.js';
import { registerFreeGoods } from './routes/free-goods.js';
import { registerReprise, repriseAvailable } from './routes/reprise.js';
import { registerLogistics } from './routes/logistics.js';

const ROLES = [
  'direction', 'commercial', 'adv', 'compta', 'marketing',
  'supply', 'appro', 'stock', 'ecommerce', 'reglementaire',
] as const;

interface Session { userId: string; brandId: string; roles: string[]; sid: string }

type Hook = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
export interface Guards {
  auth: Hook;
  ctx: (req: FastifyRequest) => { brandId: string; userId: string };
  // Exige au moins ce niveau sur l'un des domaines cités (le serveur refuse, pas seulement l'écran).
  need: (level: 'view' | 'edit', ...domains: Domain[]) => Hook[];
}

declare module 'fastify' {
  interface FastifyRequest { access?: { roles: string[]; permissions: Permissions } }
}

export { HttpError };

declare module '@fastify/jwt' {
  interface FastifyJWT { payload: Session; user: Session }
}

export interface AppOptions {
  jwtSecret: string;
  logger?: boolean;
  signupOpen?: boolean;      // inscription libre d'une marque : fermée par défaut (SIGNUP_OPEN=true pour l'ouvrir)
  secureCookies?: boolean;   // vrai en production (HTTPS)
  rateLimit?: boolean;
}

export function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true });
  const signupOpen = opts.signupOpen ?? process.env.SIGNUP_OPEN === 'true';
  const secure = opts.secureCookies ?? process.env.NODE_ENV === 'production';
  registerSecurity(app, { secureCookies: secure, rateLimit: opts.rateLimit ?? process.env.NODE_ENV !== 'test' });
  app.register(fastifyJwt, { secret: opts.jwtSecret, sign: { expiresIn: `${SECURITY.sessionHours}h` } });

  const ctx = (req: FastifyRequest) => ({ brandId: req.user.brandId, userId: req.user.userId });
  // Chaque requête : jeton valide, session encore ouverte en base, appartenance à la marque, droits relus.
  const auth = async (req: FastifyRequest, reply: FastifyReply) => {
    const t = readToken(req);
    if (!t) return reply.code(401).send({ error: 'Non connecté' });
    try {
      req.user = app.jwt.verify<Session>(t.token);
    } catch {
      return reply.code(401).send({ error: 'Non connecté' });
    }
    if (!csrfOk(req, t.viaCookie)) return reply.code(403).send({ error: 'Requête refusée' });
    const access = await withContext(ctx(req), async (db) => {
      if (!req.user.sid || !(await checkSession(db, req.user.sid, req.user.userId))) return 'expired' as const;
      return loadAccess(db);
    });
    if (access === 'expired') return reply.code(401).send({ error: 'Session terminée, reconnectez-vous' });
    if (!access) return reply.code(403).send({ error: "Vous n'avez plus accès à cette marque" });
    req.access = access;
  };
  const need = (level: 'view' | 'edit', ...domains: Domain[]): Hook[] => [auth, async (req, reply) => {
    if (!domains.some((d) => allows(req.access!.permissions, d, level))) {
      return reply.code(403).send({ error: 'Droits insuffisants' });
    }
  }];

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof z.ZodError) {
      // Une règle métier écrite dans le schéma (ex. « les échéances doivent faire 100 % ») est dite telle quelle.
      const custom = err.issues.find((i) => i.code === 'custom' && i.message && i.message !== 'Invalid input');
      return reply.code(400).send({ error: custom?.message ?? 'Données invalides', details: err.issues });
    }
    const code = (err as { code?: string }).code;
    if (code === '23505') return reply.code(409).send({ error: 'Existe déjà' });
    // Garde-fou de la base (pièce comptable figée, facture incohérente, échéances ≠ 100 %) : refus lisible, jamais une 500.
    if (code === 'P0001') return reply.code(409).send({ error: (err as Error).message });
    if (code === '40P01' || code === '40001') return reply.code(503).send({ error: 'Opération concurrente : réessayez dans un instant' });
    app.log.error(err);
    return reply.code(500).send({ error: 'Erreur interne' });
  });

  // Santé + garde-fou : si le compte base contourne les règles d'isolation, on le signale.
  app.get('/health', async (_req, reply) => {
    const r = await getPool().query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    const isolation = !r.rows[0]?.rolsuper && !r.rows[0]?.rolbypassrls;
    return reply.code(isolation ? 200 : 503).send({ ok: isolation, isolation });
  });

  // Inscription d'une nouvelle marque : la marque, son premier utilisateur (direction) et ses canaux par défaut
  // Dit à l'écran de connexion si l'inscription libre d'une marque est ouverte.
  app.get('/auth/config', async () => ({ signupOpen }));

  // Inscription d'une nouvelle marque : la marque, son premier utilisateur (direction) et ses canaux par défaut.
  // Fermée par défaut : en production, une marque est créée par un administrateur Formule.
  app.post('/signup', async (req, reply) => {
    if (!signupOpen) return reply.code(403).send({ error: "L'inscription libre est fermée. Contactez Formule pour ouvrir votre marque." });
    const body = z.object({
      brandName: z.string().min(2),
      slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
      name: z.string().min(1),
      email: z.string().email(),
      password: z.string().min(SECURITY.minPasswordLength, `Mot de passe : ${SECURITY.minPasswordLength} caractères au moins`),
    }).parse(req.body);
    const brandId = randomUUID();
    const userId = randomUUID();
    const sid = await withContext({ brandId, userId, loginEmail: body.email.toLowerCase() }, async (db) => {
      await db.query('INSERT INTO brands (id, name, slug) VALUES ($1, $2, $3)', [brandId, body.brandName, body.slug]);
      const existing = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [body.email.toLowerCase()]);
      if (existing.rowCount) throw Object.assign(new Error('email déjà utilisé'), { code: '23505' });
      await db.query('INSERT INTO users (id, email, name, password_hash) VALUES ($1, $2, $3, $4)',
        [userId, body.email.toLowerCase(), body.name, hashPassword(body.password)]);
      await db.query(`INSERT INTO memberships (brand_id, user_id, roles) VALUES ($1, $2, '{direction}')`, [brandId, userId]);
      await db.query('SELECT seed_default_permissions($1)', [brandId]);
      await db.query(`INSERT INTO channels (brand_id, code, name) VALUES
        ($1, 'FRANCE', 'France B2B'), ($1, 'EXPORT', 'Export distributeurs'), ($1, 'WEB', 'E-commerce')`, [brandId]);
      await db.query(`INSERT INTO locations (brand_id, code, name, kind) VALUES ($1, 'DEPOT', 'Entrepôt principal', 'warehouse')`, [brandId]);
      await db.query('SELECT seed_default_payment_terms($1)', [brandId]);
      await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action) VALUES ($1, $2, 'brand', $1, 'signup')`,
        [brandId, userId]);
      await logAuthEvent(db, 'login', req, userId, body.email.toLowerCase());
      return createSession(db, userId, brandId, req);
    });
    const token = app.jwt.sign({ userId, brandId, roles: ['direction'], sid });
    setSessionCookie(reply, token, secure);
    return reply.code(201).send({ token, brandId });
  });

  // Hachage factice : une adresse inconnue prend le même temps qu'un mauvais mot de passe.
  const DUMMY_HASH = hashPassword(randomUUID());

  app.post('/login', async (req, reply) => {
    const body = z.object({ email: z.string().email(), password: z.string(), brandSlug: z.string().optional() }).parse(req.body);
    const email = body.email.toLowerCase();
    // Vérification du mot de passe et verrouillage progressif, dans une même transaction.
    const outcome = await withContext({ loginEmail: email }, async (db) => {
      const user = (await db.query<{ id: string; password_hash: string; failed_logins: number; locked_minutes: number | null }>(
        `SELECT id, password_hash, failed_logins,
                CASE WHEN locked_until > now() THEN ceil(extract(epoch FROM locked_until - now()) / 60)::int END AS locked_minutes
         FROM users WHERE email = $1 FOR UPDATE`, [email])).rows[0];
      if (!user) {
        verifyPassword(body.password, DUMMY_HASH);
        await logAuthEvent(db, 'login_failed', req, null, email);
        return { ok: false as const, status: 401, error: 'Identifiants invalides' };
      }
      if (user.locked_minutes) {
        await logAuthEvent(db, 'locked', req, user.id, email);
        return { ok: false as const, status: 429,
          error: `Compte verrouillé après plusieurs essais. Réessayez dans ${user.locked_minutes} min.` };
      }
      if (!verifyPassword(body.password, user.password_hash)) {
        const failed = user.failed_logins + 1;
        const lock = failed >= SECURITY.maxFailedLogins
          ? SECURITY.lockMinutes * 2 ** Math.min(failed - SECURITY.maxFailedLogins, 6) : null;
        await db.query(`UPDATE users SET failed_logins = $2,
                          locked_until = CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(mins => $3::int) END
                        WHERE id = $1`, [user.id, failed, lock]);
        await logAuthEvent(db, lock ? 'locked' : 'login_failed', req, user.id, email);
        return lock
          ? { ok: false as const, status: 429, error: `Trop d'essais : compte verrouillé ${lock} min.` }
          : { ok: false as const, status: 401, error: 'Identifiants invalides' };
      }
      await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [user.id]);
      return { ok: true as const, userId: user.id };
    });
    if (!outcome.ok) return reply.code(outcome.status).send({ error: outcome.error });
    const userId = outcome.userId;
    const memberships = await withContext({ userId }, async (db) =>
      (await db.query<{ brand_id: string; slug: string; roles: string[] }>(
        `SELECT m.brand_id, b.slug, m.roles FROM memberships m JOIN brands b ON b.id = m.brand_id WHERE m.user_id = $1`,
        [userId])).rows);
    const m = body.brandSlug ? memberships.find((x) => x.slug === body.brandSlug) : memberships[0];
    if (!m) return reply.code(403).send({ error: 'Aucun accès à cette marque' });
    const sid = await withContext({ userId, brandId: m.brand_id }, async (db) => {
      await logAuthEvent(db, 'login', req, userId, email);
      return createSession(db, userId, m.brand_id, req);
    });
    const token = app.jwt.sign({ userId, brandId: m.brand_id, roles: m.roles, sid });
    setSessionCookie(reply, token, secure);
    return { token, brands: memberships.map((x) => x.slug) };
  });

  app.post('/logout', { preHandler: auth }, async (req, reply) => {
    await withContext(ctx(req), async (db) => {
      await db.query('UPDATE auth_sessions SET revoked_at = now() WHERE id = $1 AND user_id = app_user()', [req.user.sid]);
      await logAuthEvent(db, 'logout', req, req.user.userId, null);
    });
    clearSessionCookie(reply, secure);
    return reply.code(204).send();
  });

  // Mes connexions ouvertes (appareils), pour en couper une ou toutes
  app.get('/sessions', { preHandler: auth }, async (req) =>
    withContext(ctx(req), async (db) =>
      (await db.query(`SELECT id, created_at, last_seen_at, ip, user_agent, id = $1 AS current FROM auth_sessions
                       WHERE user_id = app_user() AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`,
        [req.user.sid])).rows));

  app.delete('/sessions/:id', { preHandler: auth }, async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await withContext(ctx(req), async (db) => {
      await db.query('UPDATE auth_sessions SET revoked_at = now() WHERE id = $1 AND user_id = app_user() AND revoked_at IS NULL', [id]);
      await logAuthEvent(db, 'revoked', req, req.user.userId, null);
    });
    return reply.code(204).send();
  });

  // Couper toutes les connexions d'un membre de la marque (départ, appareil perdu) : droit paramètres en écriture
  app.post('/settings/members/revoke-sessions', { preHandler: need('edit', 'settings') }, async (req, reply) => {
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const n = await withContext(ctx(req), async (db) => {
      const r = await db.query(`UPDATE auth_sessions s SET revoked_at = now() FROM users u
                                WHERE u.id = s.user_id AND u.email = $1 AND s.brand_id = app_brand() AND s.revoked_at IS NULL`,
        [email.toLowerCase()]);
      await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, action, data) VALUES (app_brand(), app_user(), 'member', 'revoke_sessions', $1)`,
        [JSON.stringify({ email: email.toLowerCase(), sessions: r.rowCount })]);
      return r.rowCount ?? 0;
    });
    return reply.send({ revoked: n });
  });

  app.get('/me', { preHandler: auth }, async (req) =>
    withContext(ctx(req), async (db) => {
      const brand = (await db.query('SELECT id, name, slug, currency FROM brands WHERE id = $1', [req.user.brandId])).rows[0];
      const user = (await db.query('SELECT id, email, name FROM users WHERE id = $1', [req.user.userId])).rows[0];
      // Les marques dont l'utilisateur est membre, pour le sélecteur du menu
      const brands = (await db.query(`SELECT b.slug, b.name FROM memberships m JOIN brands b ON b.id = m.brand_id
                                       WHERE m.user_id = app_user() ORDER BY b.name`)).rows;
      return { brand, brands, user, repriseBc: repriseAvailable(user.email), roles: req.access!.roles, permissions: req.access!.permissions, menus: menusFor(req.access!.permissions) };
    }));

  // Changer de marque : la connexion en cours est fermée et une nouvelle est ouverte sur l'autre marque, si l'utilisateur en est membre.
  app.post('/switch-brand', { preHandler: auth }, async (req, reply) => {
    const { brandSlug } = z.object({ brandSlug: z.string() }).parse(req.body);
    const { userId } = req.user;
    const m = await withContext({ userId }, async (db) => (await db.query<{ brand_id: string; roles: string[] }>(
      `SELECT m.brand_id, m.roles FROM memberships m JOIN brands b ON b.id = m.brand_id WHERE m.user_id = $1 AND b.slug = $2`,
      [userId, brandSlug])).rows[0]);
    if (!m) return reply.code(403).send({ error: 'Aucun accès à cette marque' });
    await withContext(ctx(req), async (db) => {
      await db.query('UPDATE auth_sessions SET revoked_at = now() WHERE id = $1 AND user_id = app_user()', [req.user.sid]);
    });
    const sid = await withContext({ userId, brandId: m.brand_id }, async (db) => {
      await logAuthEvent(db, 'login', req, userId, null);
      return createSession(db, userId, m.brand_id, req);
    });
    const token = app.jwt.sign({ userId, brandId: m.brand_id, roles: m.roles, sid });
    setSessionCookie(reply, token, secure);
    return { token };
  });

  // ---------------------------------------------------------------- Produits
  const productSchema = z.object({
    sku: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9._-]{0,39}$/, 'Code : lettres, chiffres, tiret, point (40 caractères au plus)').optional(),
    name: z.string().trim().min(1),
    kind: z.enum(KINDS).or(z.literal('component').transform(() => 'packaging' as const)),
    unit: z.enum(['u', 'g', 'kg', 'ml', 'l']).optional(),
    legacyRef: z.string().trim().min(1).max(60).optional(),
    ean: z.string().optional(),
    rangeName: z.string().optional(),
    volume: z.number().positive().optional(),
    volumeUnit: z.enum(['ml', 'g']).optional(),
    listPrice: z.number().nonnegative().optional(),
    lotTracked: z.boolean().optional(),
  });

  app.get('/products', { preHandler: auth }, async (req) => {
    const rows = await withContext(ctx(req), async (db) =>
      (await db.query(`SELECT id, sku, legacy_ref, name, kind, ean, range_name, volume, volume_unit, list_price, lot_tracked, active,
                              archived_at, archive_reason
                       FROM products ORDER BY sku`)).rows);
    // Le prix catalogue suit le domaine « prix de vente », comme sur la fiche produit.
    return allows(req.access!.permissions, 'sale_prices', 'view') ? rows : rows.map(({ list_price, ...r }) => r);
  });

  // Recherche pour l'autocomplétion : quelques résultats, le code exact puis les débuts de code, puis la désignation.
  app.get('/products/search', { preHandler: auth }, async (req) => {
    const q = z.object({ q: z.string().default(''), kinds: z.string().optional(), limit: z.coerce.number().int().min(1).max(50).default(12) }).parse(req.query);
    const kinds = q.kinds ? q.kinds.split(',').filter((k) => (KINDS as readonly string[]).includes(k)) : null;
    // Sans accents des deux côtés : « creme » trouve « Crème ».
    const words = q.q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
    return withContext(ctx(req), async (db) =>
      (await db.query(
        `SELECT sku, legacy_ref, name, kind::text AS kind, unit, range_name,
                EXISTS (SELECT 1 FROM boms b WHERE b.product_id = p.id AND b.active) AS has_bom
         FROM products p
         WHERE p.active AND ($1::text[] IS NULL OR p.kind::text = ANY($1))
           AND (SELECT bool_and(lower(p.sku) LIKE '%' || w || '%' OR COALESCE(lower(p.legacy_ref) LIKE '%' || w || '%', false) OR translate(lower(p.name), 'àâäéèêëîïôöùûüç', 'aaaeeeeiioouuuc') LIKE '%' || w || '%' OR COALESCE(p.ean = w, false)) FROM unnest($2::text[]) w) IS NOT FALSE
         ORDER BY (lower(p.sku) = $3 OR COALESCE(lower(p.legacy_ref) = $3, false)) DESC, (lower(p.sku) LIKE $3 || '%') DESC, (lower(p.name) LIKE $3 || '%') DESC, p.sku
         LIMIT $4`, [kinds, words, q.q.trim().toLowerCase(), q.limit])).rows);
  });

  app.get('/products/next-code', { preHandler: auth }, async (req) => {
    const { kind } = z.object({ kind: z.enum(KINDS) }).parse(req.query);
    return withContext(ctx(req), async (db) => ({ sku: await nextCode(db, await loadSettings(db), kind) }));
  });

  app.post('/products', { preHandler: need('edit', 'production', 'purchasing') }, async (req, reply) => {
    const p = productSchema.parse(req.body);
    const row = await withContext(ctx(req), async (db) => {
      const sku = p.sku ?? await nextCode(db, await loadSettings(db), p.kind);   // code automatique si laissé vide
      const unit = p.unit ?? (['raw_material', 'bulk'].includes(p.kind) ? 'kg' : 'u');
      const r = (await db.query(
        `INSERT INTO products (brand_id, sku, name, kind, unit, ean, range_name, volume, volume_unit, list_price, lot_tracked, legacy_ref)
         VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, sku, legacy_ref, name, kind, unit`,
        [sku, p.name, p.kind, unit, p.ean ?? null, p.rangeName ?? null, p.volume ?? null, p.volumeUnit ?? null,
          p.listPrice ?? null, p.lotTracked ?? p.kind !== 'packaging', p.legacyRef ?? null])).rows[0];
      await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action) VALUES (app_brand(), app_user(), 'product', $1, 'create')`, [r.id]);
      return r;
    });
    return reply.code(201).send(row);
  });

  // Réglages de la marque : la codification est lisible par tous (elle sert à créer un article),
  // les règles de coût et de prix seulement par ceux qui voient les coûts.
  app.get('/settings/brand', { preHandler: auth }, async (req) =>
    withContext(ctx(req), async (db) => {
      const s = await loadSettings(db);
      return allows(req.access!.permissions, 'costs', 'view') ? s : { codification: s.codification, company: s.company };
    }));

  app.put('/settings/brand', { preHandler: need('edit', 'settings') }, async (req) =>
    withContext(ctx(req), (db) => saveSettings(db, req.body)));

  // ---------------------------------------------------------------- Tiers
  const partySchema = z.object({
    code: z.string().min(1),
    name: z.string().min(1),
    roles: z.array(z.enum(['customer', 'distributor', 'vendor', 'subcontractor', 'logistician'])).min(1),
    country: z.string().length(2).optional(),
    currency: z.string().length(3).default('EUR'),
    channelCode: z.string().optional(),
    email: z.string().email().optional(),
    vatNumber: z.string().max(20).optional(),
    paymentTerm: z.string().optional(),
    billingAddress: z.string().max(400).optional(),
    shippingAddress: z.string().max(400).optional(),
  });

  app.get('/parties', { preHandler: need('view', 'sales', 'purchasing', 'production') }, async (req) =>
    withContext(ctx(req), async (db) =>
      (await db.query(`SELECT p.id, p.code, p.name, p.roles, p.country, p.currency, c.code AS channel, t.code AS payment_term,
                              p.vat_number, p.billing_address, p.shipping_address
                       FROM parties p LEFT JOIN channels c ON c.id = p.channel_id LEFT JOIN payment_terms t ON t.id = p.payment_term_id
                       ORDER BY p.code`)).rows));

  app.post('/parties', { preHandler: need('edit', 'sales', 'purchasing') }, async (req, reply) => {
    const p = partySchema.parse(req.body);
    const row = await withContext(ctx(req), async (db) => {
      const term = p.paymentTerm
        ? (await db.query<{ id: string }>('SELECT id FROM payment_terms WHERE code = $1', [p.paymentTerm.toUpperCase()])).rows[0]?.id
        : null;
      if (p.paymentTerm && !term) throw new HttpError(404, `Conditions de paiement inconnues : ${p.paymentTerm}`);
      return (await db.query(
        `INSERT INTO parties (brand_id, code, name, roles, country, currency, channel_id, email, vat_number, payment_term_id, billing_address, shipping_address)
         VALUES (app_brand(), $1, $2, $3::party_role[], $4, $5,
                 (SELECT id FROM channels WHERE code = $6), $7, $8, $9, $10, $11)
         RETURNING id, code, name, roles`,
        [p.code, p.name, p.roles, p.country?.toUpperCase() ?? null, p.currency, p.channelCode ?? null, p.email ?? null,
         p.vatNumber ?? null, term, p.billingAddress ?? null, p.shippingAddress ?? null])).rows[0];
    });
    return reply.code(201).send(row);
  });

  registerCatalogue(app, { auth, ctx, need });
  registerProduction(app, { auth, ctx, need });
  registerImports(app, { auth, ctx, need });
  registerSettings(app, { auth, ctx, need });
  registerSales(app, { auth, ctx, need });
  registerFulfilment(app, { auth, ctx, need });
  registerPurchasing(app, { auth, ctx, need });
  registerBoms(app, { auth, ctx, need });
  registerFreeGoods(app, { auth, ctx, need });
  registerReprise(app, { auth, ctx, need });
  registerLogistics(app, { auth, ctx, need });

  // Écrans : le build Vite (web/dist) est servi par la même application, donc même domaine et pas de CORS.
  // La navigation passe par l'ancre (#/catalogue), le serveur n'a que index.html et les fichiers du build à servir.
  const web = fileURLToPath(new URL('../web/dist/', import.meta.url));
  if (existsSync(web)) app.register(fastifyStatic, { root: web, wildcard: false });

  return app;
}

export { ROLES };
