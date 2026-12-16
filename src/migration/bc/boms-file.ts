// Lecture du classeur des nomenclatures de production BC (tables 99000771/99000772 et lien article → nomenclature).
// Deux tableaux sont attendus, sur une ou plusieurs feuilles :
//  - les lignes : N° nomenclature, N° composant (ou « N° »), Quantité par (ou « Quantité »), Unité (ou « Code unité »), % perte ;
//  - le lien article : N° article + N° nomenclature (champ « N° nomenclature production » de la fiche article).
// Colonnes reconnues en français ou en anglais. Seules les lignes de type « Article » sont reprises.
import { readXlsx } from '../../import/xlsx.js';
import type { RawBcBoms } from './types.js';

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[’']/g, "'");
const BOM = ['n° nomenclature', 'n° nomenclature production', 'production bom no.'];
const LINE = {
  bom: BOM,
  component: ['n° composant', 'n°', 'no.'],
  qtyPer: ['quantité par', 'quantity per'],
  qty: ['quantité', 'quantity'],
  unit: ['unité', 'code unité', 'unit of measure code'],
  scrap: ['% perte', 'scrap %'],
  type: ['type'],
  line: ['n° ligne', 'line no.'],
} as const;
const LINK = { item: ['n° article', 'item no.'], bom: BOM } as const;

export interface BomsFile extends RawBcBoms { sheet: string; boms: number; skipped: number }

export function parseBomsFile(buf: Uint8Array): BomsFile {
  const sheets = readXlsx(buf);
  let lines: RawBcBoms['lines'] | null = null;
  let links: RawBcBoms['links'] | null = null;
  let sheet = '';
  let skipped = 0;
  for (const [name, rows] of Object.entries(sheets)) {
    for (let h = 0; h < Math.min(rows.length, 10); h++) {
      const head = rows[h]!.map(norm);
      const col = (keys: readonly string[]) => keys.map((k) => head.indexOf(k)).find((i) => i >= 0) ?? -1;
      const data = rows.slice(h + 1).filter((r) => r.some((c) => c.trim()));
      const get = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
      const bom = col(BOM);
      if (bom < 0) continue;
      const item = col(LINK.item);
      const component = col(LINE.component);
      const qtyPer = col(LINE.qtyPer) >= 0 ? col(LINE.qtyPer) : col(LINE.qty);
      if (!lines && component >= 0 && qtyPer >= 0 && item < 0) {
        const unit = col(LINE.unit); const scrap = col(LINE.scrap); const type = col(LINE.type); const line = col(LINE.line);
        lines = [];
        for (const r of data) {
          const t = get(r, type);
          if (!get(r, bom) || !get(r, component) || (t && !/^(article|item)$/i.test(t))) { skipped++; continue; }
          lines.push({ bom: get(r, bom), line: num(get(r, line)) || lines.length + 1, component: get(r, component),
            qtyPer: num(get(r, qtyPer)), unit: get(r, unit), scrapPct: num(get(r, scrap)) });
        }
        sheet = name;
        break;
      }
      if (!links && item >= 0) {
        links = data.filter((r) => get(r, item) && get(r, bom)).map((r) => ({ item: get(r, item), bom: get(r, bom) }));
        break;
      }
    }
  }
  if (!lines) throw new Error('Aucune feuille avec les colonnes « N° nomenclature », « N° composant » et « Quantité par » : est-ce bien le classeur des nomenclatures ?');
  if (!links) throw new Error('Il manque le lien article → nomenclature (une feuille avec « N° article » et « N° nomenclature »).');
  return { lines, links, sheet, boms: new Set(lines.map((l) => l.bom)).size, skipped };
}

function num(s: string): number {
  if (!s) return 0;
  const n = Number(s.replace(/[\s\u202f\u00a0]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}
