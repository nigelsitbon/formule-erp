import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db/migrate.js';
import { closePool, getPool, withContext } from '../src/db/pool.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://formule:formule@localhost:5432/formule_test';
const app = buildApp({ jwtSecret: 'test-secret-assez-long-123', signupOpen: true });
const closed = buildApp({ jwtSecret: 'test-secret-assez-long-123', signupOpen: false });

let dir: { token: string; brandId: string };

const login = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/login', payload: { email, password } });
const cookieOf = (res: { cookies: { name: string; value: string }[] }) =>
  res.cookies.find((c) => c.name === 'formule_session')!;

beforeAll(async () => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(url);
  getPool(url);
  const res = await app.inject({
    method: 'POST', url: '/signup',
    payload: { brandName: 'Marque Sûre', slug: 'sure', name: 'Dir', email: 'dir@sure.test', password: 'motdepasse-solide' },
  });
  expect(res.statusCode).toBe(201);
  dir = res.json();
  const m = await app.inject({
    method: 'PUT', url: '/settings/members', headers: { authorization: `Bearer ${dir.token}` },
    payload: { email: 'adv@sure.test', name: 'ADV', roles: ['adv'], password: 'motdepasse-provisoire' },
  });
  expect(m.statusCode).toBe(204);
});

afterAll(async () => {
  await app.close();
  await closed.close();
  await closePool();
});

describe('sécurité des connexions', () => {
  it("l'inscription libre est fermée par défaut", async () => {
    const res = await closed.inject({
      method: 'POST', url: '/signup',
      payload: { brandName: 'Intrus', slug: 'intrus', name: 'X', email: 'x@intrus.test', password: 'motdepasse-solide' },
    });
    expect(res.statusCode).toBe(403);
    expect((await closed.inject({ method: 'GET', url: '/auth/config' })).json()).toEqual({ signupOpen: false });
  });

  it('refuse un mot de passe trop court', async () => {
    const res = await app.inject({
      method: 'POST', url: '/signup',
      payload: { brandName: 'Courte', slug: 'courte', name: 'X', email: 'x@courte.test', password: 'court-123' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('pose un cookie HttpOnly SameSite=Strict à la connexion', async () => {
    const res = await login('adv@sure.test', 'motdepasse-provisoire');
    expect(res.statusCode).toBe(200);
    const c = cookieOf(res);
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
  });

  it("avec le cookie, une écriture sans l'en-tête maison est refusée (requête forgée)", async () => {
    const c = cookieOf(await login('dir@sure.test', 'motdepasse-solide'));
    const cookies = { formule_session: c.value };
    expect((await app.inject({ method: 'GET', url: '/me', cookies })).statusCode).toBe(200);
    const payload = { sku: 'CSRF-1', name: 'Test', kind: 'finished' };
    expect((await app.inject({ method: 'POST', url: '/products', cookies, payload })).statusCode).toBe(403);
    const ok = await app.inject({ method: 'POST', url: '/products', cookies, payload, headers: { 'x-requested-with': 'formule' } });
    expect(ok.statusCode).toBe(201);
  });

  it('la déconnexion coupe la session côté serveur, même si le jeton est rejoué', async () => {
    const token = (await login('adv@sure.test', 'motdepasse-provisoire')).json().token as string;
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.inject({ method: 'GET', url: '/me', headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/logout', headers })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/me', headers })).statusCode).toBe(401);
  });

  it("la direction coupe toutes les connexions d'un membre", async () => {
    const token = (await login('adv@sure.test', 'motdepasse-provisoire')).json().token as string;
    const r = await app.inject({
      method: 'POST', url: '/settings/members/revoke-sessions',
      headers: { authorization: `Bearer ${dir.token}` }, payload: { email: 'adv@sure.test' },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().revoked).toBeGreaterThan(0);
    expect((await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
  });

  it('verrouille le compte après 5 mots de passe faux, même avec le bon ensuite', async () => {
    for (let i = 0; i < 4; i++) expect((await login('adv@sure.test', 'mauvais-mot-de-passe')).statusCode).toBe(401);
    expect((await login('adv@sure.test', 'mauvais-mot-de-passe')).statusCode).toBe(429);
    expect((await login('adv@sure.test', 'motdepasse-provisoire')).statusCode).toBe(429);
    const events = await withContext({ userId: undefined }, async (db) =>
      (await db.query(`SELECT kind FROM auth_events WHERE email = 'adv@sure.test' ORDER BY id`)).rows);
    expect(events).toEqual([]); // le journal n'est lisible que par la personne concernée
  });

  it('une adresse inconnue répond comme un mauvais mot de passe', async () => {
    expect((await login('personne@sure.test', 'peu-importe-123')).statusCode).toBe(401);
  });

  it('limite le nombre de tentatives de connexion par adresse IP', async () => {
    const limited = buildApp({ jwtSecret: 'test-secret-assez-long-123', rateLimit: true });
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      codes.push((await limited.inject({ method: 'POST', url: '/login', payload: { email: `x${i}@inconnu.test`, password: 'x' } })).statusCode);
    }
    await limited.close();
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('envoie les en-têtes de sécurité', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/config' });
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it("le journal d'audit ne peut être ni modifié ni effacé", async () => {
    await expect(withContext({ brandId: dir.brandId }, (db) => db.query('DELETE FROM audit_log'))).rejects.toThrow(/ajout seul/);
    await expect(withContext({ brandId: dir.brandId }, (db) => db.query(`UPDATE audit_log SET action = 'x'`))).rejects.toThrow(/ajout seul/);
  });
});

describe('changer de marque', () => {
  it("passe d'une marque à l'autre seulement si l'on en est membre, et ferme l'ancienne connexion", async () => {
    const second = await app.inject({ method: 'POST', url: '/signup',
      payload: { brandName: 'Seconde', slug: 'seconde', name: 'Dir2', email: 'dir@seconde.test', password: 'motdepasse-solide' } });
    const t2 = second.json().token;
    await app.inject({ method: 'PUT', url: '/settings/members', headers: { authorization: `Bearer ${t2}` },
      payload: { email: 'dir@sure.test', name: 'Dir', roles: ['direction'] } });
    const tok = (await login('dir@sure.test', 'motdepasse-solide')).json().token;
    const me = (await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${tok}` } })).json();
    expect(me.brands.map((b: { slug: string }) => b.slug).sort()).toEqual(['seconde', 'sure']);

    const denied = await app.inject({ method: 'POST', url: '/switch-brand', headers: { authorization: `Bearer ${tok}` },
      payload: { brandSlug: 'courte' } });
    expect(denied.statusCode).toBe(403);
    const sw = await app.inject({ method: 'POST', url: '/switch-brand', headers: { authorization: `Bearer ${tok}` },
      payload: { brandSlug: 'seconde' } });
    expect(sw.statusCode).toBe(200);
    const me2 = (await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${sw.json().token}` } })).json();
    expect(me2.brand.slug).toBe('seconde');
    expect((await app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${tok}` } })).statusCode).toBe(401);
  });
});
