// Format commun des échanges avec un logisticien.
//
// L'ERP ne parle qu'en ces quatre messages. Chaque logisticien a son traducteur (src/logistics/adapters/) qui les écrit
// ou les lit dans son propre format de fichier. Changer de logisticien = écrire un traducteur, rien d'autre ne bouge.
//
//   aller   PrepOrder       ordre de préparation : un BL « à préparer », une ligne par lot (jamais regroupées)
//   retour  PrepReport      compte rendu de préparation : ce qui est réellement parti. Une ligne absente = zéro parti.
//   retour  TrackingReport  colis et n° de suivi d'un BL (plusieurs colis, plusieurs transporteurs possibles)
//   retour  StockSnapshot   état de stock du dépôt à une date, par article et par lot, pour le rapprochement

export interface PrepOrderLine {
  shipmentLineId?: string;   // interne : relie la ligne-rang à la ligne de BL, jamais écrit dans le fichier
  lineRef: string;      // référence de ligne stable : n° de ligne de commande + rang du lot (ex. 3-001, 3-002)
  code: string;         // code article chez le logisticien (correspondance par dépôt, sinon notre code)
  sku: string;
  name: string;
  qty: number;
  lot: string | null;
  expiresOn: string | null;
}

export interface PrepOrder {
  shipment: string;     // n° de BL, la clé qui revient dans tous les retours
  order: string;
  customerRef: string | null;
  createdOn: string;
  requestedOn: string | null;
  shipTo: { code: string; name: string; address: string | null; country: string | null };
  lines: PrepOrderLine[];
}

// Une même ligne-rang peut revenir sur plusieurs lignes, une par lot réellement servi.
export interface PrepReportLine { lineNo: number; lineRef: string | null; code: string; lot: string | null; qty: number }
export interface PrepReport { shipment: string; preparedOn: string | null; lines: PrepReportLine[] }

export interface TrackingReport {
  shipment: string; carrier: string;
  tracking: string | null;      // null : pas de n° de suivi (messagerie)
  shippedOn: string | null;
  weightKg?: number | null;
  codAmount?: number | null;    // contre-remboursement
}

export interface StockSnapshotLine { lineNo: number; code: string; lot: string | null; qty: number }
export interface StockSnapshot { asOf: string; lines: StockSnapshotLine[] }

export type InboundKind = 'prep_report' | 'tracking' | 'stock';

// Un élément = ce qui se traite d'un bloc, dans une transaction : un BL confirmé, les colis d'un BL, un état de stock.
// La clé (fichier + élément) garantit qu'il n'est jamais appliqué deux fois.
export type InboundItem =
  | { kind: 'prep_report'; key: string; lineNos: number[]; data: PrepReport }
  | { kind: 'tracking'; key: string; lineNos: number[]; data: TrackingReport[] }
  | { kind: 'stock'; key: string; lineNos: number[]; data: StockSnapshot };

export interface ParsedFile {
  kind: InboundKind;
  items: InboundItem[];
  errors: { lineNo: number; detail: string }[];   // lignes illisibles : signalées, jamais ignorées
}

export interface LogisticsAdapter {
  id: string;
  label: string;
  notes: string;
  writePrepOrder(o: PrepOrder): { fileName: string; content: string };
  readFile(fileName: string, content: string): ParsedFile;   // lève une erreur si le fichier n'est pas reconnu
}

// Fichiers des logisticiens : souvent en Latin-1 (SABEX de Le Roy), parfois en UTF-8 (SABPRP). On essaie UTF-8 strict,
// sinon Latin-1 : les deux se lisent sans perdre un accent.
export function decodeFile(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); }
  catch { return new TextDecoder('latin1').decode(bytes); }
}

// Lot : vide ou « . » (article non suivi par lot chez Le Roy) = pas de lot.
export const cleanLot = (raw: string | undefined | null) => {
  const s = (raw ?? '').trim();
  return s === '' || s === '.' ? null : s;
};

// Quantités : virgule ou point décimal, jamais négatives.
export function parseQty(raw: string): number | null {
  const s = raw.trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

// Dates : AAAA-MM-JJ, JJ/MM/AAAA ou AAAAMMJJ → AAAA-MM-JJ.
export function parseDay(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}
