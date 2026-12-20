import { parseDay, parseQty, type InboundItem, type LogisticsAdapter, type ParsedFile, type PrepReport, type TrackingReport } from '../format.js';

// Traducteur d'exemple : les fichiers que Business Central échangeait avec Axelis puis Le Roy (interface Apogea).
//
// ATTENTION : la spec écrite du logisticien n'a pas encore été obtenue. Les champs viennent de ce qu'on a vu dans BC
// et dans les mails (ligne de fichier aller décrite le 24/09/2026) ; l'ordre des colonnes, le séparateur (;),
// l'absence d'en-tête et le nom du fichier d'état de stock sont des HYPOTHÈSES à caler sur la spec dès qu'on l'a.
// Ce traducteur sert à prouver la chaîne de bout en bout ; celui de Le Roy (ou d'un autre) se fera sur le même modèle.
//
//   aller   EX_<BL>.csv      n° BL ; date ; date souhaitée ; code client ; nom ; adresse ; ville ; CP ; pays ;
//                            article ; quantité ; ligne-rang ; lot      (une ligne par lot, ligne-rang 3-001, 3-002…)
//   retour  SABPRP*.csv      n° BL ; date de préparation ; article ; lot ; quantité préparée ; ligne-rang
//   retour  SABEXP*.csv      n° BL ; transporteur ; n° de suivi ; date d'expédition   (un fichier par transporteur)
//   retour  SABSTK*.csv      date de l'état ; article ; lot ; quantité            (nom et format supposés)

const SEP = ';';
const clean = (v: string | null | undefined) => (v ?? '').replace(/[;\r\n]+/g, ' ').trim();

function rows(content: string) {
  return content.replace(/^\uFEFF/, '').split(/\r?\n/)
    .map((text, i) => ({ lineNo: i + 1, cells: text.split(SEP).map((c) => c.trim()), blank: !text.trim() }))
    .filter((r) => !r.blank);
}

export const bcFtp: LogisticsAdapter = {
  id: 'bc-ftp',
  label: 'Fichiers type Business Central (EX / SABPRP / SABEXP)',
  notes: "Exemple calé sur l'interface BC ↔ Le Roy. Colonnes et séparateur à confirmer avec la spec du logisticien.",

  writePrepOrder(o) {
    const lines = o.lines.map((l) => [
      o.shipment, o.createdOn, o.requestedOn ?? '', clean(o.shipTo.code), clean(o.shipTo.name), clean(o.shipTo.address), '', '',
      clean(o.shipTo.country), clean(l.code), String(l.qty), l.lineRef, clean(l.lot),
    ].join(SEP));
    return { fileName: `EX_${o.shipment}.csv`, content: `${lines.join('\r\n')}\r\n` };
  },

  readFile(fileName, content): ParsedFile {
    const name = fileName.toUpperCase();
    if (name.startsWith('SABPRP')) return readPrep(content);
    if (name.startsWith('SABEXP')) return readTracking(content);
    if (name.startsWith('SABSTK')) return readStock(content);
    throw new Error(`Fichier non reconnu : ${fileName} (attendu SABPRP…, SABEXP… ou SABSTK…)`);
  },
};

// Lignes d'un même BL regroupées. Si une ligne d'un BL est illisible, le BL entier attend : appliquer le reste
// compterait la ligne illisible comme « non partie ».
function grouped<T>(content: string, minCells: number, read: (cells: string[], lineNo: number) => T | string) {
  const groups = new Map<string, { lineNos: number[]; values: T[]; bad: string[] }>();
  const errors: { lineNo: number; detail: string }[] = [];
  for (const r of rows(content)) {
    const shipment = r.cells[0] ?? '';
    if (!shipment) { errors.push({ lineNo: r.lineNo, detail: `ligne ${r.lineNo} : n° de BL manquant` }); continue; }
    const g = groups.get(shipment) ?? { lineNos: [], values: [], bad: [] };
    groups.set(shipment, g);
    g.lineNos.push(r.lineNo);
    const v = r.cells.length < minCells ? `ligne ${r.lineNo} : ${minCells} colonnes attendues, ${r.cells.length} reçues` : read(r.cells, r.lineNo);
    if (typeof v === 'string') g.bad.push(v); else g.values.push(v);
  }
  return { groups, errors };
}

function readPrep(content: string): ParsedFile {
  const { groups, errors } = grouped(content, 5, (c, lineNo) => {
    const qty = parseQty(c[4]!);
    if (qty === null) return `ligne ${lineNo} : quantité illisible « ${c[4]} »`;
    return { lineNo, date: parseDay(c[1] ?? ''), line: { lineNo, lineRef: c[5] || null, code: c[2]!, lot: c[3] || null, qty } };
  });
  const items: InboundItem[] = [];
  for (const [shipment, g] of groups) {
    if (g.bad.length) { errors.push(...g.bad.map((detail) => ({ lineNo: g.lineNos[0]!, detail: `${shipment} : ${detail}` }))); continue; }
    const data: PrepReport = { shipment, preparedOn: g.values.find((v) => v.date)?.date ?? null, lines: g.values.map((v) => v.line) };
    items.push({ kind: 'prep_report', key: shipment, lineNos: g.lineNos, data });
  }
  return { kind: 'prep_report', items, errors };
}

function readTracking(content: string): ParsedFile {
  const { groups, errors } = grouped(content, 3, (c, lineNo) => {
    if (!c[1] || !c[2]) return `ligne ${lineNo} : transporteur ou n° de suivi manquant`;
    return { shipment: c[0]!, carrier: c[1], tracking: c[2], shippedOn: parseDay(c[3] ?? '') } satisfies TrackingReport;
  });
  const items: InboundItem[] = [];
  for (const [shipment, g] of groups) {
    if (g.bad.length) { errors.push(...g.bad.map((detail) => ({ lineNo: g.lineNos[0]!, detail: `${shipment} : ${detail}` }))); continue; }
    items.push({ kind: 'tracking', key: shipment, lineNos: g.lineNos, data: g.values });
  }
  return { kind: 'tracking', items, errors };
}

// Un état de stock ne s'applique qu'entier : une ligne illisible fausserait le rapprochement.
function readStock(content: string): ParsedFile {
  const all = rows(content);
  const errors: { lineNo: number; detail: string }[] = [];
  let asOf: string | null = null;
  const lines = [];
  for (const r of all) {
    const day = parseDay(r.cells[0] ?? '');
    const qty = parseQty(r.cells[3] ?? '');
    if (r.cells.length < 4 || !day || !r.cells[1] || qty === null) { errors.push({ lineNo: r.lineNo, detail: `ligne ${r.lineNo} illisible` }); continue; }
    if (asOf && day !== asOf) { errors.push({ lineNo: r.lineNo, detail: `ligne ${r.lineNo} : date ${day} différente du reste du fichier (${asOf})` }); continue; }
    asOf = day;
    lines.push({ lineNo: r.lineNo, code: r.cells[1], lot: r.cells[2] || null, qty });
  }
  if (errors.length || !asOf) {
    return { kind: 'stock', items: [], errors: errors.length ? errors : [{ lineNo: 0, detail: 'État de stock vide' }] };
  }
  return { kind: 'stock', items: [{ kind: 'stock', key: 'stock', lineNos: lines.map((l) => l.lineNo), data: { asOf, lines } }], errors };
}
