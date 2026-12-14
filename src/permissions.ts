import type pg from 'pg';

// Les 8 domaines de la matrice des droits (cf. migrations/0004_permissions.sql)
export const DOMAINS = ['sales', 'sale_prices', 'costs', 'purchasing', 'production', 'stock', 'invoicing', 'settings'] as const;
export type Domain = (typeof DOMAINS)[number];
export type Level = 'none' | 'view' | 'edit';
export type Permissions = Record<Domain, Level>;

const RANK: Record<Level, number> = { none: 0, view: 1, edit: 2 };
export const allows = (p: Permissions, domain: Domain, level: Exclude<Level, 'none'>) => RANK[p[domain]] >= RANK[level];

// Menus de la barre latérale et le droit minimal pour les voir. Le front n'affiche que ceux-là.
export const MENUS: { key: string; label: string; anyOf: Domain[] }[] = [
  { key: 'home', label: 'Accueil', anyOf: [] },
  { key: 'sales', label: 'Ventes', anyOf: ['sales', 'invoicing'] },
  { key: 'catalogue', label: 'Catalogue', anyOf: ['sale_prices', 'costs', 'production'] },
  { key: 'production', label: 'Fabrication', anyOf: ['production'] },
  { key: 'stock', label: 'Stock', anyOf: ['stock'] },
  { key: 'purchasing', label: 'Achats', anyOf: ['purchasing'] },
  { key: 'parties', label: 'Tiers', anyOf: ['sales', 'purchasing'] },
  { key: 'settings', label: 'Paramètres', anyOf: ['settings'] },
];

export function menusFor(p: Permissions) {
  return MENUS.filter((m) => m.anyOf.length === 0 || m.anyOf.some((d) => allows(p, d, 'view'))).map(({ key, label }) => ({ key, label }));
}

// Rôles relus en base (un rôle retiré s'applique tout de suite), puis le plus haut niveau par domaine.
export async function loadAccess(db: pg.PoolClient): Promise<{ roles: string[]; permissions: Permissions } | null> {
  const m = (await db.query<{ roles: string[] }>(
    'SELECT roles::text[] AS roles FROM memberships WHERE user_id = app_user() AND brand_id = app_brand()')).rows[0];
  if (!m) return null;
  const read = () => db.query<{ domain: Domain; level: Level }>(
    `SELECT domain, MAX(level)::text AS level FROM role_permissions WHERE role::text = ANY($1) GROUP BY domain`, [m.roles]);
  let rows = (await read()).rows;
  if (!rows.length && !(await db.query('SELECT 1 FROM role_permissions LIMIT 1')).rowCount) {
    await db.query('SELECT seed_default_permissions(app_brand())');   // marque inscrite avant la matrice
    rows = (await read()).rows;
  }
  const permissions = Object.fromEntries(DOMAINS.map((d) => [d, 'none'])) as Permissions;
  for (const r of rows) permissions[r.domain] = r.level;
  return { roles: m.roles, permissions };
}
