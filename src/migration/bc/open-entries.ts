// Lecture de l'export BC « Écritures comptables article » filtré sur Ouvert = Oui.
// Une ligne ouverte = une quantité encore en stock, avec son emplacement et son lot : c'est ce qui permet
// de ventiler le stock BC par dépôt et par lot. Colonnes reconnues en français ou en anglais.
import { readXlsx } from '../../import/xlsx.js';
import type { RawOpenEntry } from './types.js';

const COLS = {
  item: ['n° article', 'item no.'],
  location: ['code magasin', 'location code'],
  lot: ['n° lot', 'lot no.'],
  remaining: ['quantité restante', 'remaining quantity'],
  open: ['ouvert', 'open'],
  expires: ["date d'expiration", 'expiration date'],
  lotDate: ['date premier lot'],
} as const;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[’']/g, "'");

export interface OpenEntriesFile { entries: RawOpenEntry[]; rows: number; skipped: number; sheet: string; hasExpiry: boolean }

export function parseOpenEntries(buf: Uint8Array): OpenEntriesFile {
  const sheets = readXlsx(buf);
  for (const [sheet, rows] of Object.entries(sheets)) {
    const h = rows.findIndex((r) => r.some((c) => COLS.item.includes(norm(c) as never)) && r.some((c) => COLS.remaining.includes(norm(c) as never)));
    if (h < 0) continue;
    const head = rows[h]!.map(norm);
    const col = (k: keyof typeof COLS) => head.findIndex((c) => (COLS[k] as readonly string[]).includes(c));
    const ci = { item: col('item'), location: col('location'), lot: col('lot'), remaining: col('remaining'), open: col('open'), expires: col('expires'), lotDate: col('lotDate') };
    if (ci.location < 0) throw new Error('Colonne « Code magasin » absente de l\'export.');
    const entries: RawOpenEntry[] = [];
    let skipped = 0;
    const data = rows.slice(h + 1).filter((r) => r.some((c) => c.trim()));
    for (const r of data) {
      const get = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
      const qty = num(get(ci.remaining));
      const open = ci.open < 0 || /^(1|true|oui|yes|vrai)$/i.test(get(ci.open));
      if (!get(ci.item) || !open || !(qty > 0)) { skipped++; continue; }
      entries.push({ item: get(ci.item), location: get(ci.location), lot: get(ci.lot) || null, qty,
        expires: isoDate(get(ci.expires)), lotDate: isoDate(get(ci.lotDate)) });
    }
    return { entries, rows: data.length, skipped, sheet, hasExpiry: ci.expires >= 0 };
  }
  throw new Error('Aucune feuille avec les colonnes « N° article » et « Quantité restante » : est-ce bien l\'export des écritures article ?');
}

function num(s: string): number {
  if (!s) return 0;
  const n = Number(s.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

// Excel range les dates en nombre de jours depuis le 30/12/1899 ; BC peut aussi écrire 31/12/2026 ou 2026-12-31.
export function isoDate(s: string): string | null {
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000);
    return d.getUTCFullYear() > 1900 ? d.toISOString().slice(0, 10) : null;
  }
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return null;
}
