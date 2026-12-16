import { strFromU8, unzipSync } from 'fflate';

// Lecture minimale d'un classeur .xlsx en mémoire : feuilles → lignes de cellules texte.
// Pas de dépendance lourde, rien n'est écrit sur disque, et une limite de taille évite les « bombes zip ».
const MAX_UNCOMPRESSED = 50 * 1024 * 1024;

const decode = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/g, '&');

const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1]!)).join('');

function colIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, '');
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export type Sheets = Record<string, string[][]>;

export function readXlsx(buf: Uint8Array): Sheets {
  let total = 0;
  const files = unzipSync(buf, {
    filter: (f) => {
      total += f.originalSize;
      if (total > MAX_UNCOMPRESSED) throw new Error('Fichier trop volumineux une fois décompressé');
      return f.name.startsWith('xl/') && f.name.endsWith('.xml') || f.name.endsWith('.rels');
    },
  });
  // Certains logiciels (Business Central) préfixent les balises (<x:row>, <x:c>…) : on retire les préfixes d'espace de noms.
  const read = (name: string) => (files[name] ? strFromU8(files[name]!).replace(/<(\/?)[A-Za-z][\w.-]*:/g, '<$1') : '');
  const workbook = read('xl/workbook.xml');
  if (!workbook) throw new Error("Ce fichier n'est pas un classeur Excel (.xlsx)");

  const rels = new Map<string, string>();
  for (const m of read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = /\bId="([^"]+)"/.exec(m[1]!)?.[1];
    const target = /\bTarget="([^"]+)"/.exec(m[1]!)?.[1];
    if (id && target) rels.set(id, target.replace(/^\/?xl\//, '').replace(/^\//, ''));
  }
  const shared = [...read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]!));

  const sheets: Sheets = {};
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/>/g)) {
    const name = decode(/\bname="([^"]*)"/.exec(m[1]!)?.[1] ?? '');
    const rid = /\br:id="([^"]+)"/.exec(m[1]!)?.[1];
    const xml = rid ? read(`xl/${rels.get(rid)}`) : '';
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const cells: string[] = [];
      for (const c of (r[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]!;
        const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1];
        const body = c[2] ?? '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value = '';
        if (type === 's') value = shared[Number(v)] ?? '';
        else if (type === 'inlineStr') value = texts(body);
        else if (v !== undefined) value = decode(v);
        cells[ref ? colIndex(ref) : cells.length] = value.trim();
      }
      rows.push(Array.from(cells, (x) => x ?? ''));
    }
    sheets[name] = rows;
  }
  return sheets;
}
