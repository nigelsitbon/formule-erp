import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Guards } from '../app.js';
import { withContext } from '../db/pool.js';
import { HttpError } from '../errors.js';
import { DOMAINS } from '../permissions.js';
import { hashPassword } from '../auth.js';

const ROLE_ENUM = z.enum(['direction', 'commercial', 'adv', 'compta', 'marketing', 'supply', 'appro', 'stock', 'ecommerce', 'reglementaire']);

// Matrice des droits de la marque : la direction la règle, les menus et les données suivent.
export function registerSettings(app: FastifyInstance, { ctx, need }: Guards) {
  app.get('/settings/permissions', { preHandler: need('view', 'settings') }, async (req) =>
    withContext(ctx(req), async (db) => {
      const rows = (await db.query<{ role: string; domain: string; level: string }>(
        'SELECT role::text AS role, domain, level::text AS level FROM role_permissions ORDER BY role, domain')).rows;
      const matrix: Record<string, Record<string, string>> = {};
      for (const r of rows) (matrix[r.role] ??= {})[r.domain] = r.level;
      return { domains: DOMAINS, matrix };
    }));

  app.put('/settings/permissions', { preHandler: need('edit', 'settings') }, async (req, reply) => {
    const b = z.object({
      role: z.enum(['commercial', 'adv', 'compta', 'marketing', 'supply', 'appro', 'stock', 'ecommerce', 'reglementaire', 'direction']),
      domain: z.enum(DOMAINS),
      level: z.enum(['none', 'view', 'edit']),
    }).parse(req.body);
    // La direction garde toujours tout : personne ne peut s'enfermer dehors.
    if (b.role === 'direction') throw new HttpError(400, 'Les droits de la direction ne se modifient pas');
    await withContext(ctx(req), async (db) => {
      const before = (await db.query<{ level: string }>('SELECT level::text AS level FROM role_permissions WHERE role = $1 AND domain = $2', [b.role, b.domain])).rows[0];
      await db.query(
        `INSERT INTO role_permissions (brand_id, role, domain, level) VALUES (app_brand(), $1, $2, $3)
         ON CONFLICT (brand_id, role, domain) DO UPDATE SET level = EXCLUDED.level`, [b.role, b.domain, b.level]);
      await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, action, from_state, to_state, data)
                      VALUES (app_brand(), app_user(), 'permission', 'update', $1, $2, $3)`,
        [before?.level ?? null, b.level, JSON.stringify({ role: b.role, domain: b.domain })]);
    });
    return reply.code(204).send();
  });

  // Membres de la marque. Pour le MVP, la direction crée le compte avec un mot de passe provisoire ;
  // l'invitation par e-mail viendra ensuite. Une personne peut cumuler plusieurs rôles.
  app.get('/settings/members', { preHandler: need('view', 'settings') }, async (req) =>
    withContext(ctx(req), async (db) =>
      (await db.query(`SELECT u.email, u.name, m.roles::text[] AS roles FROM memberships m JOIN users u ON u.id = m.user_id
                       WHERE m.brand_id = app_brand() ORDER BY u.name`)).rows));

  app.put('/settings/members', { preHandler: need('edit', 'settings') }, async (req, reply) => {
    const b = z.object({ email: z.string().email(), name: z.string().min(1), roles: z.array(ROLE_ENUM).min(1),
      password: z.string().min(12, 'Mot de passe provisoire : 12 caractères au moins').optional() }).parse(req.body);
    const email = b.email.toLowerCase();
    await withContext({ ...ctx(req), loginEmail: email }, async (db) => {
      let user = (await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0];
      if (!user) {
        if (!b.password) throw new HttpError(400, 'Mot de passe provisoire obligatoire pour un nouveau compte');
        user = (await db.query<{ id: string }>('INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id',
          [email, b.name, hashPassword(b.password)])).rows[0]!;
      }
      if (user.id === ctx(req).userId && !b.roles.includes('direction')) {
        throw new HttpError(400, 'Vous ne pouvez pas retirer votre propre rôle direction');
      }
      await db.query(`INSERT INTO memberships (brand_id, user_id, roles) VALUES (app_brand(), $1, $2::member_role[])
                      ON CONFLICT (brand_id, user_id) DO UPDATE SET roles = EXCLUDED.roles`, [user.id, b.roles]);
      await db.query(`INSERT INTO audit_log (brand_id, actor_id, entity, entity_id, action, data) VALUES (app_brand(), app_user(), 'member', $1, 'set_roles', $2)`,
        [user.id, JSON.stringify(b.roles)]);
    });
    return reply.code(204).send();
  });
}
