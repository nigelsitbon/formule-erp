import type pg from 'pg';
import type { BrandSettings } from './brand-settings.js';

// Coût de revient à plusieurs niveaux. Un coffret contient des produits finis, qui ont leur propre nomenclature,
// qui contient du vrac, qui a peut-être la sienne… On remonte tout, en mémoire, une seule lecture par requête.
// Un article sans nomenclature est valorisé au prix de son fournisseur par défaut, au palier atteint pour la quantité achetée.

interface Line { componentId: string; qty: number; scrapPct: number }
interface Bom { id: string; productId: string; subcontractor: string | null; subcontractorName: string | null; version: number; processing: number; output: number; lines: Line[] }
interface Supplier { id: string; vendor: string; vendorName: string; base: number; moq: number | null; source: string; sourceRef: string | null;
  quotedOn: string | null; validUntil: string | null; expired: boolean; expiringSoon: boolean; breaks: { min: number; price: number }[] }
export interface Article { id: string; sku: string; legacy_ref: string | null; name: string; kind: string; unit: string; unit_cost: string | null }

export interface Cost { unit: number | null; missing: number; expired: number; via: 'bom' | 'supplier' | 'recorded' | 'none'; bomId?: string; recorded?: number }

export class CostEngine {
  private memo = new Map<string, Cost>();
  constructor(
    readonly settings: BrandSettings,
    readonly articles: Map<string, Article>,
    readonly bySku: Map<string, Article>,
    readonly boms: Map<string, Bom[]>,          // par produit, nomenclatures actives
    readonly suppliers: Map<string, Supplier>,  // par produit, fournisseur par défaut
  ) {}

  static async load(db: pg.PoolClient, settings: BrandSettings): Promise<CostEngine> {
    const days = settings.costing.quoteWarningDays;
    // Une connexion ne traite qu'une requête à la fois : on les enchaîne (Promise.all sur un même client est refusé par pg 9).
    const arts = await db.query<Article>(`SELECT id, sku, legacy_ref, name, kind::text AS kind, unit, unit_cost FROM products`);
    const bomRows = await db.query(`SELECT b.id, b.product_id, b.version, b.processing_cost, b.output_qty, s.code AS sub, s.name AS sub_name
                FROM boms b LEFT JOIN parties s ON s.id = b.subcontractor_id WHERE b.active`);
    const lineRows = await db.query(`SELECT l.bom_id, l.component_id, l.qty, l.scrap_pct FROM bom_lines l JOIN boms b ON b.id = l.bom_id WHERE b.active`);
    const supRows = await db.query(`SELECT ps.id, ps.product_id, ps.unit_price, ps.moq, ps.source::text AS source, ps.source_ref, ps.quoted_on::text, ps.valid_until::text,
                       ps.valid_until < CURRENT_DATE AS expired, ps.valid_until < CURRENT_DATE + $1::int AS soon, v.code, v.name
                FROM product_suppliers ps JOIN parties v ON v.id = ps.vendor_id WHERE ps.is_default`, [days]);
    const breakRows = await db.query(`SELECT product_supplier_id, min_qty, unit_price FROM supplier_price_breaks ORDER BY min_qty`);
    const articles = new Map(arts.rows.map((a) => [a.id, a]));
    const bySku = new Map<string, Article>();
    for (const a of arts.rows) if (a.legacy_ref) bySku.set(a.legacy_ref, a);
    for (const a of arts.rows) bySku.set(a.sku, a);   // le code actuel l'emporte sur une ancienne référence identique
    const lines = new Map<string, Line[]>();
    for (const l of lineRows.rows) {
      const list = lines.get(l.bom_id) ?? [];
      list.push({ componentId: l.component_id, qty: Number(l.qty), scrapPct: Number(l.scrap_pct) });
      lines.set(l.bom_id, list);
    }
    const boms = new Map<string, Bom[]>();
    for (const b of bomRows.rows) {
      const list = boms.get(b.product_id) ?? [];
      list.push({ id: b.id, productId: b.product_id, subcontractor: b.sub, subcontractorName: b.sub_name, version: b.version,
        processing: Number(b.processing_cost), output: Number(b.output_qty), lines: lines.get(b.id) ?? [] });
      boms.set(b.product_id, list);
    }
    const breaks = new Map<string, { min: number; price: number }[]>();
    for (const r of breakRows.rows) {
      const list = breaks.get(r.product_supplier_id) ?? [];
      list.push({ min: Number(r.min_qty), price: Number(r.unit_price) });
      breaks.set(r.product_supplier_id, list);
    }
    const suppliers = new Map<string, Supplier>(supRows.rows.map((s) => [s.product_id, {
      id: s.id, vendor: s.code, vendorName: s.name, base: Number(s.unit_price), moq: s.moq === null ? null : Number(s.moq),
      source: s.source, sourceRef: s.source_ref, quotedOn: s.quoted_on, validUntil: s.valid_until, expired: !!s.expired, expiringSoon: !!s.soon && !s.expired,
      breaks: breaks.get(s.id) ?? [] }]));
    return new CostEngine(settings, articles, bySku, boms, suppliers);
  }

  supplierPrice(productId: string, qty: number): number | null {
    const s = this.suppliers.get(productId);
    if (!s) return null;
    let price = s.base;
    for (const b of s.breaks) if (b.min <= qty) price = b.price;
    return price;
  }

  perUnit(bom: { output: number }, l: { qty: number; scrapPct: number }): number {
    return (l.qty * (this.settings.costing.includeScrap ? 1 + l.scrapPct / 100 : 1)) / bom.output;
  }

  // Coût d'une nomenclature (saisie ou enregistrée) pour une série de `batch` unités.
  bomCost(bom: { output: number; processing: number; lines: Line[] }, batch: number, stack: Set<string> = new Set()): Cost {
    let total = bom.processing;
    let missing = 0;
    let expired = 0;
    let recorded = 0;
    for (const l of bom.lines) {
      const per = this.perUnit(bom, l);
      const c = this.productCost(l.componentId, per * batch, stack);
      if (c.unit === null) missing += 1; else total += per * c.unit;
      if (c.via === 'recorded') recorded += 1; else if (c.via === 'bom') recorded += c.recorded ?? 0;
      missing += c.via === 'bom' ? c.missing : 0;
      expired += c.expired;
    }
    return { unit: total, missing, expired, via: 'bom', recorded };
  }

  // Coût unitaire d'un article acheté ou fabriqué en `qty` unités.
  productCost(productId: string, qty: number, stack: Set<string> = new Set()): Cost {
    const key = `${productId}@${qty}`;
    const cached = this.memo.get(key);
    if (cached) return cached;
    if (stack.has(productId)) throw new CycleError(this.articles.get(productId)?.sku ?? productId);
    const boms = this.boms.get(productId);
    let result: Cost;
    if (boms?.length) {
      stack.add(productId);
      const costs = boms.map((b) => ({ b, c: this.bomCost(b, qty, stack) }));
      stack.delete(productId);
      const pick = this.settings.costing.reference === 'latest'
        ? costs.reduce((a, x) => (x.b.version > a.b.version ? x : a))
        : costs.reduce((a, x) => ((x.c.unit ?? Infinity) < (a.c.unit ?? Infinity) ? x : a));
      result = { ...pick.c, bomId: pick.b.id };
    } else {
      const s = this.suppliers.get(productId);
      const unit = this.supplierPrice(productId, qty);
      // Sans tarif fournisseur, le coût enregistré sur l'article (ex. coût unitaire repris de BC) sert de repli, signalé comme tel.
      const rec = this.articles.get(productId)?.unit_cost;
      const recorded = unit === null && rec !== null && rec !== undefined && Number(rec) > 0 ? Number(rec) : null;
      result = recorded !== null
        ? { unit: recorded, missing: 0, expired: 0, via: 'recorded' }
        : { unit, missing: unit === null ? 1 : 0, expired: s?.expired ? 1 : 0, via: unit === null ? 'none' : 'supplier' };
    }
    this.memo.set(key, result);
    return result;
  }

  // Une nomenclature de `productId` contenant ces composants créerait-elle une boucle (le coffret se contient lui-même) ?
  findCycle(productId: string, componentIds: string[]): string | null {
    const seen = new Set<string>();
    const walk = (id: string): boolean => {
      if (id === productId) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return (this.boms.get(id) ?? []).some((b) => b.lines.some((l) => walk(l.componentId)));
    };
    const bad = componentIds.find((c) => walk(c));
    return bad ? this.articles.get(bad)?.sku ?? bad : null;
  }
}

export class CycleError extends Error {
  constructor(public sku: string) { super(`Boucle de nomenclature sur ${sku}`); }
}
