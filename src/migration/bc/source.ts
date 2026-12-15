// Lecture des données brutes dans le miroir BC Explorer (Postgres, en lecture seule).
// Une transaction READ ONLY est ouverte : même avec un compte qui aurait trop de droits, rien ne peut être écrit.
// Quand LSDS publiera les pages BC manquantes (lots, dépôts, nomenclatures), elles s'ajouteront ici.
import pg from 'pg';
import type { RawDataset } from './types.js';

export async function readBcMirror(url: string, opts: { asOf?: string } = {}): Promise<RawDataset> {
  const client = new pg.Client({ connectionString: url, ssl: /sslmode=(require|verify)/.test(url) ? { rejectUnauthorized: false } : undefined });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    const q = async <T extends pg.QueryResultRow>(sql: string) => (await client.query<T>(sql)).rows;
    const extractedAt = opts.asOf ?? new Date().toISOString().slice(0, 10);

    const attrs = await q<{ itemnumber: string; attributename: string; valuetext: string | null }>(
      'SELECT itemnumber, attributename, valuetext FROM item_attributes');
    const byItem = new Map<string, Record<string, string>>();
    for (const a of attrs) byItem.set(a.itemnumber, { ...(byItem.get(a.itemnumber) ?? {}), [a.attributename]: a.valuetext ?? '' });

    const items = (await q<{
      number: string; name: string; category: string; uom: string; type: string; blocked: string; gtin: string;
      inventory: string; unitprice: string; unitcost: string; lastmove: string | null;
    }>(`WITH lm AS (SELECT itemnumber, max(postingdate) AS d FROM itemledgerentries GROUP BY 1)
        SELECT i.number, i.displayname AS name, coalesce(i.itemcategorycode, '') AS category, coalesce(i.baseunitofmeasurecode, '') AS uom,
               coalesce(i.type, '') AS type, i.blocked::text AS blocked, coalesce(i.gtin, '') AS gtin,
               coalesce(i.inventory, 0)::text AS inventory, coalesce(i.unitprice, 0)::text AS unitprice, coalesce(i.unitcost, 0)::text AS unitcost,
               left(lm.d::text, 10) AS lastmove
        FROM items i LEFT JOIN lm ON lm.itemnumber = i.number ORDER BY i.number`)).map((r) => ({
      number: r.number, name: r.name ?? '', category: r.category, uom: r.uom, type: r.type,
      blocked: ['1', 'true', 't'].includes(String(r.blocked).toLowerCase()), gtin: r.gtin,
      inventory: Number(r.inventory), unitPrice: Number(r.unitprice), unitCost: Number(r.unitcost),
      lastMove: r.lastmove, attributes: byItem.get(r.number) ?? {},
    }));

    // Les deux derniers OF de chaque article produit (un OF = un article en sortie), avec leurs consommations.
    const ofLines = (await q<{ of: string; rank: string; output: string; q: string; d: string; component: string; consumed: string }>(
      `WITH o AS (
         SELECT documentnumber, max(itemnumber) AS item, sum(quantity) AS q, max(postingdate) AS d
         FROM itemledgerentries WHERE entrytype = 'Output'
         GROUP BY 1 HAVING count(DISTINCT itemnumber) = 1 AND sum(quantity) > 0),
       r AS (SELECT *, row_number() OVER (PARTITION BY item ORDER BY d DESC, documentnumber DESC) AS rn FROM o)
       SELECT r.documentnumber AS of, r.rn::text AS rank, r.item AS output, r.q::text AS q, left(r.d::text, 10) AS d,
              c.itemnumber AS component, (-sum(c.quantity))::text AS consumed
       FROM r JOIN itemledgerentries c ON c.documentnumber = r.documentnumber AND c.entrytype = 'Consumption'
       WHERE r.rn <= 2
       GROUP BY 1, 2, 3, 4, 5, 6`)).map((r) => ({
      of: r.of, rank: Number(r.rank), outputItem: r.output, outputQty: Number(r.q), postedOn: r.d,
      component: r.component, consumed: Number(r.consumed),
    }));

    const locations = (await q<{ code: string; name: string; city: string | null }>(
      'SELECT code, coalesce(displayname, code) AS name, city FROM locations ORDER BY code'));

    const vendors = (await q<{ number: string; name: string; country: string | null; email: string | null; blocked: string | null; last: string | null }>(
      `WITH a AS (SELECT vendorno, max(postingdate) AS d FROM vendorledgerentries GROUP BY 1)
       SELECT v.number, v.displayname AS name, v.country, v.email, v.blocked::text AS blocked, left(a.d::text, 10) AS last
       FROM vendors v LEFT JOIN a ON a.vendorno = v.number ORDER BY v.number`)).map((v) => ({
      number: v.number, name: v.name ?? v.number, country: v.country, email: v.email,
      blocked: !!v.blocked && !['', '_x0020_', ' ', '0', 'false'].includes(v.blocked.trim()), lastActivity: v.last,
    }));

    const customers = (await q<{ number: string; name: string; country: string | null; email: string | null; blocked: string | null; last: string | null; channel: string | null; rev: string | null }>(
      `WITH inv AS (SELECT customernumber, max(invoicedate) AS d,
                           mode() WITHIN GROUP (ORDER BY nullif(shortcutdimension1code, '')) AS ch,
                           sum(CASE WHEN invoicedate >= (CURRENT_DATE - interval '24 months')::date::text THEN totalamountexcludingtax ELSE 0 END) AS rev
                    FROM salesinvoices GROUP BY 1)
       SELECT c.number, c.displayname AS name, c.country, c.email, c.blocked::text AS blocked,
              left(inv.d::text, 10) AS last, inv.ch AS channel, inv.rev::text AS rev
       FROM customers c LEFT JOIN inv ON inv.customernumber = c.number ORDER BY c.number`)).map((c) => ({
      number: c.number, name: c.name ?? c.number, country: c.country, email: c.email,
      blocked: !!c.blocked && !['', '_x0020_', ' ', '0', 'false'].includes(c.blocked.trim()),
      lastInvoice: c.last, channel: c.channel, revenue24m: Number(c.rev ?? 0),
    }));

    await client.query('COMMIT');
    return { extractedAt, items, ofLines, locations, vendors, customers };
  } finally {
    await client.end();
  }
}
