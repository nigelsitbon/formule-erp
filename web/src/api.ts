// Appels à l'API, avec le jeton de session gardé dans le navigateur.
const KEY = 'formule.token';
export const session = {
  get: () => localStorage.getItem(KEY),
  set: (t: string) => localStorage.setItem(KEY, t),
  clear: () => localStorage.removeItem(KEY),
};

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

export async function api<T = any>(path: string, init: { method?: string; json?: unknown; body?: BodyInit; contentType?: string } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = session.get();
  if (token) headers.authorization = `Bearer ${token}`;
  let body = init.body;
  if (init.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(init.json); }
  if (init.contentType) headers['content-type'] = init.contentType;
  const res = await fetch(path, { method: init.method ?? (body ? 'POST' : 'GET'), headers, body });
  if (res.status === 401) { session.clear(); window.location.hash = '#/connexion'; }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok && !(res.status === 422 && data)) throw new ApiError(res.status, data?.error ?? 'Le serveur ne répond pas. Réessayez dans un instant.', data);
  return data as T;
}

export const euro = (v: unknown, digits = 2) =>
  v === null || v === undefined || v === '' ? '—'
    : Number(v).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });
export const qty = (v: unknown) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 4 }));
