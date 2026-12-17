import type pg from 'pg';
import { z } from 'zod';

// Réglages de la marque. Chaque marque a ses règles : codification, coût de référence, prix conseillés.
// Le document stocké ne contient que ce qui a été changé ; le reste vient des valeurs par défaut ci-dessous.

export const KINDS = ['finished', 'kit', 'bulk', 'raw_material', 'packaging', 'marketing', 'service'] as const;
export type Kind = (typeof KINDS)[number];

const codeRule = z.object({ prefix: z.string().regex(/^[A-Z0-9]{0,6}$/), digits: z.number().int().min(3).max(8) });
const channelRule = z.object({
  method: z.enum(['manual', 'coef']),
  coef: z.number().positive().max(100).default(3),
  rounding: z.enum(['none', 'cent10', 'end90', 'unit']).default('none'),
});

export const settingsSchema = z.object({
  codification: z.object({
    separator: z.enum(['-', '', '.']),
    rules: z.object(Object.fromEntries(KINDS.map((k) => [k, codeRule])) as Record<Kind, typeof codeRule>),
  }),
  costing: z.object({
    // Quand un produit a plusieurs nomenclatures (deux façonniers), laquelle fait foi pour son coût ?
    reference: z.enum(['cheapest', 'latest']),
    includeScrap: z.boolean(),
    defaultBatch: z.number().positive(),
    quoteWarningDays: z.number().int().min(0).max(365),
  }),
  pricing: z.object({ channels: z.record(z.string(), channelRule) }),
  // Identité de la société, imprimée sur les bons de livraison et les factures (mentions obligatoires).
  company: z.object({
    legalName: z.string().max(120),
    address: z.string().max(400),
    siren: z.string().max(20),
    vatNumber: z.string().max(20),
    legalForm: z.string().max(80),
    rcs: z.string().max(80),
    iban: z.string().max(40),
    bic: z.string().max(15),
    email: z.string().max(120),
    phone: z.string().max(30),
  }),
});
export type BrandSettings = z.infer<typeof settingsSchema>;

export const DEFAULTS: BrandSettings = {
  codification: {
    separator: '-',
    rules: {
      finished: { prefix: 'PF', digits: 5 },
      kit: { prefix: 'CF', digits: 5 },
      bulk: { prefix: 'VR', digits: 5 },
      raw_material: { prefix: 'MP', digits: 5 },
      packaging: { prefix: 'AC', digits: 5 },
      marketing: { prefix: 'OM', digits: 5 },
      service: { prefix: 'SV', digits: 5 },
    },
  },
  costing: { reference: 'cheapest', includeScrap: true, defaultBatch: 5000, quoteWarningDays: 30 },
  pricing: { channels: {} },
  company: { legalName: '', address: '', siren: '', vatNumber: '', legalForm: '', rcs: '', iban: '', bic: '', email: '', phone: '' },
};

function merge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(over) || typeof base !== 'object' || base === null) {
    return (over === undefined ? base : over) as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) out[k] = merge((base as Record<string, unknown>)[k], v);
  return out as T;
}

export async function loadSettings(db: pg.PoolClient): Promise<BrandSettings> {
  const r = await db.query<{ data: unknown }>('SELECT data FROM brand_settings WHERE brand_id = app_brand()');
  const merged = merge(DEFAULTS, r.rows[0]?.data ?? {});
  const parsed = settingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULTS;
}

export async function saveSettings(db: pg.PoolClient, patch: unknown): Promise<BrandSettings> {
  const current = await loadSettings(db);
  const next = settingsSchema.parse(merge(current, patch));
  await db.query(
    `INSERT INTO brand_settings (brand_id, data, updated_by) VALUES (app_brand(), $1, app_user())
     ON CONFLICT (brand_id) DO UPDATE SET data = EXCLUDED.data, updated_at = now(), updated_by = EXCLUDED.updated_by`, [next]);
  return next;
}

// Prochain code libre pour un type : préfixe + numéro suivant le plus grand déjà pris (imports compris).
export async function nextCode(db: pg.PoolClient, s: BrandSettings, kind: Kind): Promise<string> {
  const { prefix, digits } = s.codification.rules[kind];
  const head = prefix + (prefix ? s.codification.separator : '');
  const r = await db.query<{ n: string | null }>(
    `SELECT MAX(substring(sku FROM $2)::bigint)::text AS n FROM products
     WHERE lower(sku) LIKE lower($1) || '%' AND substring(sku FROM $2) IS NOT NULL`,
    [head, `^${head.replace(/[.\\-]/g, '\\$&')}(\\d+)$`]);
  const next = Number(r.rows[0]?.n ?? 0) + 1;
  return head + String(next).padStart(digits, '0');
}

// Prix conseillé d'un canal à partir du coût de revient, selon la règle de la marque.
export function suggestedPrice(rule: z.infer<typeof channelRule> | undefined, cost: number | null): number | null {
  if (!rule || rule.method !== 'coef' || cost === null) return null;
  const raw = cost * rule.coef;
  switch (rule.rounding) {
    case 'cent10': return Math.ceil(raw * 10) / 10;
    case 'unit': return Math.ceil(raw);
    case 'end90': return Math.round((Math.max(0, Math.ceil(raw - 0.9)) + 0.9) * 100) / 100;
    default: return Math.round(raw * 100) / 100;
  }
}
