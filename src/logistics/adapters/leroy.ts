import { bcFtp } from './bc-ftp.js';
import { cleanLot, parseDay, parseQty, type InboundItem, type LogisticsAdapter, type ParsedFile, type PrepReport, type TrackingReport } from '../format.js';

// Traducteur Le Roy (WMS Reflex), écrit sur de VRAIS fichiers transmis par Valentin le 19/12/2026 :
// SABPRP321.csv, SABPRP322.csv (15 et 16/12/2026), SABEX03…07082026*.csv (août 2026).
//
// Ce qu'on a vu :
//  - séparateur « ; », une ligne d'en-tête, fins de ligne CRLF (SABEX) ou LF (SABPRP), Latin-1 (SABEX) ou UTF-8 (SABPRP) ;
//  - SABPRP : Commande ; Ligne ; Reference client ; Ref Lot ; Qte préparée ; Date (AAAAMMJJ)
//      · « Commande » = n° de l'expédition envoyée (EX26…), « Ligne » = ligne-rang de l'ordre (1-001, 2-003…) ;
//      · LE DÉPÔT CHOISIT LE LOT : une même ligne-rang revient avec plusieurs lots (24 du lot A + 6 du lot B) ;
//      · lot vide ou « . » pour les articles sans lot ; lots au format libre (26.0175, X4614, SW327C, 18/09/2026…) ;
//      · « Reference client » = notre code AR (AR000583 ou AR0004839) ; Le Roy connaît aussi l'EAN et ses propres codes ;
//      · une ligne de l'ordre non servie est ABSENTE du fichier (4 BL sur 216 dans l'échantillon) ;
//      · un BL est entier dans un seul fichier, numéroté en séquence (SABPRP321, 322…).
//  - SABEX : Commande ; Code GTF ; Code client ; Nom client ; Adresse 1 ; Adresse 2 ; CP ; Ville ; Poids ;
//            Date expédition (AAAAMMJJ) ; Code transporteur ; montant contre remboursement
//      · une ligne par BL, plusieurs transporteurs dans le même fichier (5102, 5160, 8511) ;
//      · « Code GTF » = n° de suivi, sauf en messagerie où il répète le n° de BL (pas de suivi) ;
//      · poids et contre-remboursement en décimales à virgule.
//
// Pas encore vu : un vrai fichier aller (EX…), un état de stock. L'aller reprend donc le format décrit par Rachel
// (traducteur bc-ftp) et l'état de stock garde le format supposé SABSTK. À caler dès qu'on a un exemple.

const SEP = ';';

function table(content: string, header: RegExp) {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const out: { lineNo: number; cells: string[] }[] = [];
  lines.forEach((text, i) => {
    if (!text.trim()) return;
    if (i === 0 && header.test(text)) return;   // ligne d'en-tête
    out.push({ lineNo: i + 1, cells: text.split(SEP).map((c) => c.trim()) });
  });
  return out;
}

function readPrep(content: string): ParsedFile {
  const groups = new Map<string, { lineNos: number[]; lines: PrepReport['lines']; date: string | null; bad: string[] }>();
  const errors: { lineNo: number; detail: string }[] = [];
  for (const r of table(content, /^commande;ligne;/i)) {
    const [shipment, lineRef, code, lot, rawQty, rawDate] = r.cells;
    if (!shipment) { errors.push({ lineNo: r.lineNo, detail: `ligne ${r.lineNo} : n° d'expédition manquant` }); continue; }
    const g = groups.get(shipment) ?? { lineNos: [], lines: [], date: null, bad: [] };
    groups.set(shipment, g);
    g.lineNos.push(r.lineNo);
    const qty = parseQty(rawQty ?? '');
    if (r.cells.length < 5) g.bad.push(`ligne ${r.lineNo} : 6 colonnes attendues, ${r.cells.length} reçues`);
    else if (!code) g.bad.push(`ligne ${r.lineNo} : référence article manquante`);
    else if (qty === null) g.bad.push(`ligne ${r.lineNo} : quantité illisible « ${rawQty} »`);
    else if (lineRef && !/^\d+-\d{3}$/.test(lineRef)) g.bad.push(`ligne ${r.lineNo} : ligne-rang illisible « ${lineRef} »`);
    else {
      g.lines.push({ lineNo: r.lineNo, lineRef: lineRef || null, code, lot: cleanLot(lot), qty });
      g.date ??= parseDay(rawDate ?? '');
    }
  }
  const items: InboundItem[] = [];
  for (const [shipment, g] of groups) {
    // Une ligne illisible bloque tout le BL : l'appliquer sans elle la compterait comme non partie.
    if (g.bad.length) { errors.push(...g.bad.map((d) => ({ lineNo: g.lineNos[0]!, detail: `${shipment} : ${d}` }))); continue; }
    items.push({ kind: 'prep_report', key: shipment, lineNos: g.lineNos, data: { shipment, preparedOn: g.date, lines: g.lines } });
  }
  return { kind: 'prep_report', items, errors };
}

function readTracking(content: string): ParsedFile {
  const groups = new Map<string, { lineNos: number[]; parcels: TrackingReport[] }>();
  const errors: { lineNo: number; detail: string }[] = [];
  for (const r of table(content, /^commande;code gtf;/i)) {
    const c = r.cells;
    const shipment = c[0] ?? '';
    if (!shipment || c.length < 11) { errors.push({ lineNo: r.lineNo, detail: `ligne ${r.lineNo} illisible (${c.length} colonnes)` }); continue; }
    const carrier = c[10]!;
    if (!carrier) { errors.push({ lineNo: r.lineNo, detail: `${shipment} : code transporteur manquant` }); continue; }
    const gtf = c[1] ?? '';
    const g = groups.get(shipment) ?? { lineNos: [], parcels: [] };
    groups.set(shipment, g);
    g.lineNos.push(r.lineNo);
    g.parcels.push({
      shipment, carrier,
      tracking: gtf && gtf !== shipment ? gtf : null,
      shippedOn: parseDay(c[9] ?? ''),
      weightKg: parseQty(c[8] ?? ''),
      codAmount: parseQty(c[11] ?? '') || null,
    });
  }
  const items: InboundItem[] = [...groups].map(([shipment, g]) => ({ kind: 'tracking' as const, key: shipment, lineNos: g.lineNos, data: g.parcels }));
  return { kind: 'tracking', items, errors };
}

export const leroy: LogisticsAdapter = {
  id: 'leroy',
  label: 'Le Roy (Reflex) : EX / SABPRP / SABEX',
  notes: "Lu sur de vrais fichiers Le Roy (SABPRP, SABEX). Le dépôt choisit le lot : réglez « qui choisit le lot » sur « le dépôt ». "
    + "Pas encore vu : un fichier aller EX et un état de stock (formats supposés).",
  writePrepOrder: (o) => bcFtp.writePrepOrder(o),
  readFile(fileName, content) {
    const name = fileName.toUpperCase();
    if (name.startsWith('SABPRP')) return readPrep(content);
    if (name.startsWith('SABEX')) return readTracking(content);
    if (name.startsWith('SABSTK')) return bcFtp.readFile(fileName, content);
    throw new Error(`Fichier non reconnu : ${fileName} (attendu SABPRP…, SABEX… ou SABSTK…)`);
  },
};
