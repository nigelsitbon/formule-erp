// Appels à l'API. La session vit dans un cookie HttpOnly posé par le serveur : le code de la page
// ne voit jamais le jeton. L'en-tête x-requested-with prouve au serveur que l'appel vient de nos écrans.

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

export async function api<T = any>(path: string, init: { method?: string; json?: unknown; body?: BodyInit; contentType?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'formule' };
  let body = init.body;
  if (init.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(init.json); }
  if (init.contentType) headers['content-type'] = init.contentType;
  const method = init.method ?? (body ? 'POST' : 'GET');
  // Chaque action qui écrit porte une clé d'idempotence : si le réseau coupe, on renvoie une fois la même demande
  // avec la même clé, et le serveur ne refait rien de ce qui a déjà été enregistré (src/idempotency.ts).
  if (method === 'POST') headers['idempotency-key'] = crypto.randomUUID();
  const send = () => fetch(path, { method, headers, body, credentials: 'same-origin' });
  let res: Response;
  try { res = await send(); }
  catch (err) {
    if (method !== 'POST' || body instanceof FormData) throw err;
    await new Promise((r) => setTimeout(r, 800));
    res = await send();
  }
  if (res.status === 401 && path !== '/login' && path !== '/me') window.location.hash = '#/connexion';
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok && !(res.status === 422 && data)) throw new ApiError(res.status, data?.error ?? 'Le serveur ne répond pas. Réessayez dans un instant.', data);
  return data as T;
}

export const euro = (v: unknown, digits = 2) =>
  v === null || v === undefined || v === '' ? '—'
    : Number(v).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });
export const qty = (v: unknown) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 4 }));
