// Nettoyage d'une extraction Business Central : fonctions pures, sans base de données.
// Entrée : données brutes BC. Sortie : données propres au format Formule, ce qui est écarté (avec la raison)
// et les anomalies à traiter. Les règles elles-mêmes sont dans rules.ts.
import {
  ARCHIVE_AFTER_MONTHS, ATTRIBUTE_FLAGS, BOM_MAX_SCRAP_PCT, BOM_STABLE_PCT, CATEGORY_KIND, CATEGORY_NAMES, CHANNELS,
  FAMILY_NAMES, LOCATION_RULES, NAME_KIND, PARTY_HINTS, RANGE_NAMES, STOCK_LOCATION, UOM, VOLUME_FACTOR,
} from './rules.js';
import type {
  CleanBom, CleanBomLine, CleanCategory, CleanDataset, CleanItem, CleanLocation, CleanParty, CleanStockLine, Excluded, Issue, Kind,
  RawDataset, RawItem, RawOfLine, RawOpenEntry,
} from './types.js';

/** Majuscules sans accents ni ponctuation : pour comparer des libellés saisis à la main. */
export const normalize = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

const frDate = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const fr = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 4 });

export function monthsBefore(iso: string, months: number): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

/** Clé de contrôle EAN-8/12/13/14 (modulo 10, pondération 3-1 depuis la droite). */
export function eanValid(code: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop()!;
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

/** Contenance lue dans un libellé : « EDP 50ML », « BIDON 5L », « BOUGIE 200G ». Toutes les mentions, ramenées en ml ou g. */
export function volumesInName(name: string): { value: number; unit: 'ml' | 'g' }[] {
  const out: { value: number; unit: 'ml' | 'g' }[] = [];
  for (const m of normalize(name.replace(/(\d),(\d)/g, '$1.$2')).matchAll(/(?:^|\s|[^A-Z0-9.])(\d+(?:\.\d+)?)\s*(ML|CL|KG|GR|MG|G|L)(?=\s|$)/g)) {
    const f = VOLUME_FACTOR[m[2]!]!;
    out.push({ value: Math.round(Number(m[1]) * f.factor * 1000) / 1000, unit: f.unit });
  }
  return out;
}

export function rangeName(senteur: string | undefined): { name: string | null; known: boolean } {
  const v = (senteur ?? '').trim();
  if (!v) return { name: null, known: true };
  const hit = RANGE_NAMES.find((r) => r.match.test(v));
  return hit ? { name: hit.name, known: true } : { name: v, known: false };
}

export function kindOf(item: Pick<RawItem, 'category' | 'type' | 'name'>): { kind: Kind; flags: string[]; how: 'category' | 'type' | 'name' | 'default' } {
  const cat = item.category.trim().toUpperCase();
  const byCat = cat ? CATEGORY_KIND.find((r) => r.match.test(cat)) : undefined;
  if (byCat) return { kind: byCat.kind, flags: byCat.flags ?? [], how: 'category' };
  if (/^service|non/i.test(item.type)) return { kind: 'service', flags: [], how: 'type' };
  const n = normalize(item.name);
  const byName = NAME_KIND.find((r) => r.match.test(n));
  if (byName) return { kind: byName.kind, flags: [], how: 'name' };
  return { kind: 'packaging', flags: [], how: 'default' };
}

export function clean(raw: RawDataset): CleanDataset {
  const issues: Issue[] = [];
  const excluded: Excluded[] = [];
  const issue = (entity: Issue['entity'], ref: string, code: string, severity: Issue['severity'], message: string) =>
    issues.push({ entity, ref, code, severity, message });
  const cutoff = monthsBefore(raw.extractedAt, ARCHIVE_AFTER_MONTHS);
  const since = `depuis le ${frDate(cutoff)}`;

  // ------------------------------------------------------------ Catégories
  const categories: CleanCategory[] = [];
  for (const code of [...new Set(raw.items.map((i) => i.category.trim()).filter(Boolean))].sort()) {
    const fam = code.split(/[\s-]/)[0]!;
    categories.push({ code, name: CATEGORY_NAMES[code] ?? code, family: FAMILY_NAMES[fam] ?? 'Autres' });
    if (!CATEGORY_NAMES[code]) issue('article', code, 'category_unnamed', 'info', `Catégorie « ${code} » reprise sous son code : lui donner un nom lisible.`);
  }

  // ------------------------------------------------------------ Articles
  const items: CleanItem[] = [];
  for (const r of raw.items) {
    const { kind, flags, how } = kindOf(r);
    if (how === 'name') issue('article', r.number, 'kind_from_name', 'warning', `Sans catégorie BC : type « ${kind} » déduit du libellé, à confirmer.`);
    if (how === 'default') issue('article', r.number, 'kind_unknown', 'warning', `Sans catégorie BC et libellé non reconnu : classé en conditionnement, à confirmer.`);

    let unit = UOM[r.uom.toUpperCase()];
    if (!unit) { unit = 'u'; issue('article', r.number, 'unit_unknown', 'warning', `Unité BC « ${r.uom} » inconnue : comptée à l'unité.`); }
    if ((kind === 'bulk' || kind === 'raw_material') && unit === 'u') {
      issue('article', r.number, 'bulk_counted_by_unit', 'info', `${kind === 'bulk' ? 'Vrac' : 'Matière première'} compté à l'unité dans BC (« ${r.name} ») : vérifier s'il s'agit d'un contenant plein.`);
    }

    // Contenance : libellé d'abord (unité explicite), attribut « Contenance » ensuite (nombre seul).
    let volume: number | null = null;
    let volumeUnit: 'ml' | 'g' | null = null;
    const found = volumesInName(r.name);
    const distinct = [...new Map(found.map((v) => [`${v.value}${v.unit}`, v])).values()];
    if (kind !== 'kit' && kind !== 'service' && distinct.length) {
      volume = distinct[0]!.value; volumeUnit = distinct[0]!.unit;
      if (distinct.length > 1) issue('article', r.number, 'volume_ambiguous', 'info', `Plusieurs contenances dans le libellé (${distinct.map((v) => `${fr(v.value)} ${v.unit}`).join(', ')}) : ${fr(volume)} ${volumeUnit} retenu.`);
    }
    const attr = Number(String(r.attributes.Contenance ?? '').replace(',', '.'));
    if (attr > 0) {
      if (volume === null && kind !== 'kit') {
        volume = attr; volumeUnit = 'ml';
        issue('article', r.number, 'volume_unit_assumed', 'info', `Contenance ${fr(attr)} prise dans l'attribut BC, unité supposée ml.`);
      } else if (volume !== null && Math.abs(volume - attr) > 0.001 && !(volumeUnit === 'ml' && Math.abs(volume / 1000 - attr) < 0.001)) {
        issue('article', r.number, 'volume_conflict', 'warning', `Contenance du libellé (${fr(volume)} ${volumeUnit}) différente de l'attribut BC (${fr(attr)}) : le libellé est retenu.`);
      }
    }

    const range = rangeName(r.attributes.Senteur);
    if (!range.known) issue('article', r.number, 'range_unknown', 'info', `Senteur BC « ${range.name} » reprise telle quelle comme gamme.`);
    const allFlags = new Set(flags);
    for (const [attrName, flag] of Object.entries(ATTRIBUTE_FLAGS)) if (attrName in r.attributes && r.attributes[attrName] !== 'Non') allFlags.add(flag);
    if ('Périmé' in r.attributes) issue('article', r.number, 'expired_attribute', 'warning', 'Marqué « Périmé » dans BC : stock à contrôler.');

    // Archivage : bloqué dans BC, ou ni mouvement ni stock depuis 24 mois.
    const moved = !!r.lastMove && r.lastMove >= cutoff;
    let archived = false;
    let archiveReason: string | null = null;
    if (r.blocked) {
      archived = true;
      archiveReason = moved ? 'Bloqué dans BC' : `Bloqué dans BC, aucun mouvement ${since}`;
      if (r.inventory > 0 && /^inventory$/i.test(r.type)) issue('stock', r.number, 'blocked_with_stock', 'warning', `Bloqué dans BC mais ${fr(r.inventory)} ${unit} en stock : à écouler, détruire ou débloquer.`);
    } else if (!moved && (r.inventory === 0 || !/^inventory$/i.test(r.type))) {
      archived = true;
      archiveReason = r.lastMove ? `Aucun mouvement ${since} (dernier le ${frDate(r.lastMove)})` : 'Jamais mouvementé';
    } else if (!moved && r.inventory > 0 && /^inventory$/i.test(r.type)) {
      issue('stock', r.number, 'dormant_stock', 'warning', `Stock dormant : ${fr(r.inventory)} ${unit} sans mouvement ${since}. À écouler, détruire ou archiver.`);
    }

    // Un service ou un article « non stocké » BC n'a pas de stock, même si BC lui affiche un solde.
    const stocked = /^inventory$/i.test(r.type) && kind !== 'service';
    let stock = stocked ? r.inventory : 0;
    if (stock < 0) {
      issue('stock', r.number, 'stock_negative', 'error', `Stock négatif dans BC (${fr(stock)} ${unit}) : repris à 0, à corriger par un inventaire.`);
      stock = 0;
    }
    if ((kind === 'finished' || kind === 'kit') && !archived && !(r.unitCost > 0)) {
      issue('article', r.number, 'cost_missing', 'warning', 'Produit vendu sans coût de revient dans BC.');
    }

    items.push({
      legacyRef: r.number, name: r.name.replace(/\s+/g, ' ').trim(), kind, category: r.category.trim() || null, unit,
      volume, volumeUnit, ean: null, printedEan: null, range: range.name, flags: [...allFlags].sort(),
      unitCost: r.unitCost > 0 ? r.unitCost : null, listPrice: r.unitPrice > 0 ? r.unitPrice : null, stock,
      lotTracked: ['finished', 'kit', 'bulk', 'raw_material'].includes(kind), archived, archiveReason,
    });
  }

  // EAN : il appartient au produit vendu. Le même code saisi sur ses étiquettes et étuis devient un « EAN imprimé ».
  const byCode = new Map(items.map((i) => [i.legacyRef, i]));
  const rawByCode = new Map(raw.items.map((i) => [i.number, i]));
  const groups = new Map<string, CleanItem[]>();
  for (const r of raw.items) {
    const g = r.gtin.trim();
    if (!g) continue;
    if (!eanValid(g)) issue('article', r.number, 'ean_invalid', 'warning', `EAN « ${g} » invalide (longueur ou clé de contrôle) : non repris.`);
    else groups.set(g, [...(groups.get(g) ?? []), byCode.get(r.number)!]);
  }
  const sellable = (i: CleanItem) => i.kind === 'finished' || i.kind === 'kit' || (i.kind === 'marketing' && i.flags.includes('sellable'));
  for (const [gtin, members] of groups) {
    const owners = members.filter(sellable)
      .sort((a, b) => Number(a.archived) - Number(b.archived) || (rawByCode.get(b.legacyRef)!.lastMove ?? '').localeCompare(rawByCode.get(a.legacyRef)!.lastMove ?? ''));
    const owner = owners[0];
    for (const m of members) {
      if (m === owner) m.ean = gtin;
      else m.printedEan = gtin;
    }
    const active = owners.filter((o) => !o.archived);
    if (active.length > 1) {
      issue('article', owner!.legacyRef, 'ean_duplicate', 'error',
        `EAN ${gtin} porté par ${active.length} produits actifs (${active.map((o) => o.legacyRef).join(', ')}) : gardé sur ${owner!.legacyRef}, à corriger sur les autres.`);
    }
  }

  // Doublons de libellé entre articles actifs : proposés à la fusion, jamais fusionnés sans validation.
  const byName = new Map<string, CleanItem[]>();
  for (const i of items) if (!i.archived) byName.set(normalize(i.name), [...(byName.get(normalize(i.name)) ?? []), i]);
  for (const same of byName.values()) {
    if (same.length > 1) {
      issue('article', same[0]!.legacyRef, 'name_duplicate', 'warning',
        `Même libellé pour ${same.map((s) => s.legacyRef).join(', ')} (« ${same[0]!.name} ») : fusion à valider.`);
    }
  }

  // ------------------------------------------------------------ Nomenclatures déduites des OF
  // Avec le classeur des nomenclatures BC, la déduction des OF ne sert plus qu'à retrouver la façon (frais de fabrication) :
  // ses anomalies et ses écarts sont alors ignorés.
  const boms: CleanBom[] = [];
  const ofBoms: CleanBom[] = raw.bcBoms ? [] : boms;
  const ofIssue: typeof issue = raw.bcBoms ? () => 0 : issue;
  const ofExcluded: Excluded[] = raw.bcBoms ? [] : excluded;
  const byOutput = new Map<string, RawOfLine[]>();
  for (const l of raw.ofLines) byOutput.set(l.outputItem, [...(byOutput.get(l.outputItem) ?? []), l]);
  for (const [product, rawLines] of [...byOutput].sort(([a], [b]) => a.localeCompare(b))) {
    if (!byCode.has(product)) { ofExcluded.push({ entity: 'nomenclature', ref: product, reason: 'Article produit absent de la reprise' }); continue; }
    // Rangs renumérotés : l'OF le plus récent disponible devient le rang 1, même si l'extraction n'a gardé qu'un OF plus ancien.
    const ranks = [...new Set(rawLines.map((l) => l.rank))].sort((a, b) => a - b);
    const lines = rawLines.map((l) => ({ ...l, rank: ranks.indexOf(l.rank) + 1 }));
    const perUnit = (rank: number) => {
      const m = new Map<string, number>();
      for (const l of lines.filter((x) => x.rank === rank && x.component !== product && x.outputQty > 0)) {
        m.set(l.component, (m.get(l.component) ?? 0) + l.consumed / l.outputQty);
      }
      return m;
    };
    const first = lines.find((l) => l.rank === 1)!;
    const p1 = perUnit(1);
    const p2 = perUnit(2);
    const out: CleanBomLine[] = [];
    let missing = false;
    let processingCost = 0;
    for (const [component, pu] of [...p1].sort(([a], [b]) => a.localeCompare(b))) {
      const c = byCode.get(component);
      if (!c) { missing = true; ofIssue('nomenclature', product, 'component_missing', 'error', `Composant ${component} consommé par l'OF ${first.of} mais absent des articles.`); continue; }
      if (!(pu > 0)) continue;
      // Un service consommé par l'OF (frais de fabrication) n'est pas un composant : c'est la façon, en euros par produit.
      if (c.kind === 'service') { processingCost += pu * (c.unitCost ?? 0); continue; }
      out.push(bomLine(component, pu, c.unit, product, ofIssue));
    }
    // Les services ne comptent pas dans la comparaison des deux OF.
    for (const k of [...p2.keys()]) if (byCode.get(k)?.kind === 'service') p2.delete(k);
    for (const k of [...p1.keys()]) if (byCode.get(k)?.kind === 'service') p1.delete(k);
    if (!out.length || missing) {
      ofExcluded.push({ entity: 'nomenclature', ref: product, reason: missing ? 'Composant introuvable' : 'Aucune consommation exploitable' });
      continue;
    }
    let confidence: CleanBom['confidence'] = 'probable';
    const prev = lines.find((l) => l.rank === 2);
    let compared = '';
    if (prev && p2.size) {
      const diffs: string[] = [];
      for (const k of new Set([...p1.keys(), ...p2.keys()])) {
        const a = p1.get(k); const b = p2.get(k);
        if (a === undefined || b === undefined) diffs.push(`${k} ${a === undefined ? 'absent du dernier OF' : "absent de l'OF précédent"}`);
        else if (Math.abs(a - b) / Math.max(a, b) * 100 > BOM_STABLE_PCT) diffs.push(`${k} ${fr(round(b, 4))} → ${fr(round(a, 4))}`);
      }
      confidence = diffs.length ? 'to_check' : 'sure';
      compared = diffs.length ? `, différente de l'OF ${prev.of}` : `, confirmée par l'OF ${prev.of}`;
      if (diffs.length) ofIssue('nomenclature', product, 'bom_unstable', 'warning', `Les deux derniers OF diffèrent : ${diffs.slice(0, 4).join(' ; ')}${diffs.length > 4 ? '…' : ''}.`);
    }
    ofBoms.push({ product, lines: out, confidence, processingCost: round(processingCost, 4),
      source: `Déduite de l'OF ${first.of} du ${frDate(first.postedOn)} (${fr(first.outputQty)} produits)${compared}` });
  }


  // ------------------------------------------------------------ Nomenclatures réelles de BC (classeur Excel)
  if (raw.bcBoms) {
    const facon = new Map(ofBoms.map((b) => [b.product, b.processingCost]));
    const byBom = new Map<string, NonNullable<RawDataset['bcBoms']>['lines']>();
    for (const l of raw.bcBoms.lines) byBom.set(l.bom, [...(byBom.get(l.bom) ?? []), l]);
    const used = new Set<string>();
    const seen = new Set<string>();
    for (const link of [...raw.bcBoms.links].sort((x, y) => x.item.localeCompare(y.item))) {
      const product = link.item;
      if (seen.has(product)) continue;
      seen.add(product);
      const bomLines = byBom.get(link.bom);
      if (!bomLines) { excluded.push({ entity: 'nomenclature', ref: product, reason: `Nomenclature ${link.bom} absente du classeur` }); continue; }
      used.add(link.bom);
      if (!byCode.has(product)) { excluded.push({ entity: 'nomenclature', ref: product, reason: `Article produit absent de la reprise (nomenclature ${link.bom})` }); continue; }
      const out: CleanBomLine[] = [];
      let missing = false;
      let doubtful = false;
      let processingCost = 0;
      for (const l of [...bomLines].sort((x, y) => x.line - y.line)) {
        const c = byCode.get(l.component);
        if (!c) { missing = true; issue('nomenclature', product, 'component_missing', 'error', `Composant ${l.component} de la nomenclature ${link.bom} absent des articles.`); continue; }
        if (!(l.qtyPer > 0)) { issue('nomenclature', product, 'zero_quantity', 'info', `${l.component} : quantité nulle dans la nomenclature ${link.bom}, ligne ignorée.`); continue; }
        if (c.kind === 'service') { processingCost += l.qtyPer * (c.unitCost ?? 0); continue; }
        const from = UOM[l.unit.trim().toUpperCase()] ?? (l.unit.trim() ? null : c.unit);
        const factor = from ? unitFactor(from, c.unit) : null;
        if (factor === null) {
          doubtful = true;
          issue('nomenclature', product, 'unit_mismatch', 'warning',
            `${l.component} : ${fr(l.qtyPer)} ${l.unit || '?'} dans BC mais l'article se gère en ${c.unit}, quantité reprise telle quelle.`);
        }
        out.push({ component: l.component, qty: Number((l.qtyPer * (factor ?? 1)).toPrecision(6)), unit: c.unit, scrapPct: round(l.scrapPct, 2) });
      }
      if (!out.length || missing) {
        excluded.push({ entity: 'nomenclature', ref: product, reason: missing ? 'Composant introuvable' : 'Nomenclature vide' });
        continue;
      }
      const shared = raw.bcBoms.links.filter((x) => x.bom === link.bom).length;
      boms.push({ product, lines: out, confidence: doubtful ? 'to_check' : 'sure',
        processingCost: round(processingCost || (facon.get(product) ?? 0), 4),
        source: `Nomenclature BC ${link.bom}${shared > 1 ? ` (partagée par ${shared} articles)` : ''}` });
    }
    for (const bom of [...byBom.keys()].sort()) {
      if (!used.has(bom)) excluded.push({ entity: 'nomenclature', ref: bom, reason: 'Nomenclature BC rattachée à aucun article' });
    }
    // Un article fabriqué d'après ses OF mais sans nomenclature dans BC : signalé, non repris.
    for (const b of ofBoms) {
      if (!seen.has(b.product)) issue('nomenclature', b.product, 'no_bc_bom', 'info', "Fabriqué d'après ses OF mais sans nomenclature dans BC : à créer si l'article est toujours fabriqué.");
    }
  }

  // Une nomenclature qui se contient elle-même (A consomme B qui consomme A) bloquerait le calcul du coût : écartée.
  const graph = new Map(boms.map((b) => [b.product, b.lines.map((l) => l.component)]));
  const inCycle = new Set<string>();
  const done = new Set<string>();
  const visit = (node: string, path: string[]) => {
    if (path.includes(node)) { path.slice(path.indexOf(node)).forEach((n) => inCycle.add(n)); return; }
    if (done.has(node)) return;
    for (const next of graph.get(node) ?? []) visit(next, [...path, node]);
    done.add(node);
  };
  for (const b of boms) visit(b.product, []);
  for (const p of inCycle) {
    issue('nomenclature', p, 'bom_cycle', 'error', 'Nomenclature en boucle (un composant contient le produit lui-même) : non reprise.');
    excluded.push({ entity: 'nomenclature', ref: p, reason: 'Boucle de nomenclature' });
  }
  if (inCycle.size) boms.splice(0, boms.length, ...boms.filter((b) => !inCycle.has(b.product)));

  // ------------------------------------------------------------ Tiers
  const parties = new Map<string, CleanParty>();
  for (const v of raw.vendors) {
    const recent = !!v.lastActivity && v.lastActivity >= cutoff;
    parties.set(v.number, { code: v.number, name: v.name.trim(), roles: ['vendor'], country: country(v.country), email: email(v.email),
      channel: null, archived: v.blocked || !recent,
      archiveReason: v.blocked ? 'Bloqué dans BC' : recent ? null : `Aucune écriture ${since}` });
  }
  for (const c of raw.customers) {
    // Compte de test ou fiche vide. Un compte générique (« DIVERS ») reste actif mais est signalé.
    const suspect = /TEST/i.test(c.number) || !c.name.trim();
    if (/^(DIVERS|CLIENTS? DIVERS|COMPTANT)$/i.test(c.name.trim())) issue('client', c.number, 'generic_account', 'info', `Compte générique « ${c.name.trim()} » : ventes sans client identifié.`);
    const ch = c.channel ? CHANNELS[c.channel] : undefined;
    const recent = !!c.lastInvoice && c.lastInvoice >= cutoff;
    const party: CleanParty = { code: c.number, name: c.name.trim(), roles: [ch?.role ?? 'customer'], country: country(c.country),
      email: email(c.email), channel: ch?.channel ?? null, archived: c.blocked || !recent || suspect,
      archiveReason: suspect ? 'Compte de test ou code incomplet' : c.blocked ? 'Bloqué dans BC' : recent ? null : `Aucune facture ${since}` };
    if (suspect) issue('client', c.number, 'suspect_account', 'warning', `Compte « ${c.number} · ${c.name} » ressemble à un compte de test : archivé.`);
    const same = parties.get(c.number);
    if (same) {
      if (normalize(same.name) === normalize(party.name)) {
        same.roles.push(...party.roles); same.channel = party.channel;
        same.archived = same.archived && party.archived; same.archiveReason = same.archived ? same.archiveReason : null;
        issue('client', c.number, 'customer_and_vendor', 'info', `${c.number} est à la fois client et fournisseur : un seul tiers avec les deux rôles.`);
      } else {
        party.code = `${c.number}-C`;
        parties.set(party.code, party);
        issue('client', c.number, 'code_collision', 'warning', `Code ${c.number} utilisé par le fournisseur « ${same.name} » et le client « ${party.name} » : client repris sous ${party.code}.`);
      }
    } else parties.set(c.number, party);
    if (!c.email && !party.archived) issue('client', c.number, 'email_missing', 'info', 'Client actif sans e-mail.');
  }
  const activeByName = new Map<string, CleanParty[]>();
  for (const p of parties.values()) if (!p.archived && p.roles.some((r) => r === 'customer' || r === 'distributor')) {
    activeByName.set(normalize(p.name), [...(activeByName.get(normalize(p.name)) ?? []), p]);
  }
  for (const same of activeByName.values()) if (same.length > 1) {
    issue('client', same[0]!.code, 'name_duplicate', 'warning', `Même nom pour ${same.map((s) => s.code).join(', ')} (« ${same[0]!.name} ») : fusion à valider.`);
  }

  // ------------------------------------------------------------ Emplacements
  const locations: CleanLocation[] = [];
  const vendorsList = [...parties.values()].filter((p) => p.roles.includes('vendor'));
  const customersList = [...parties.values()].filter((p) => !p.roles.includes('vendor'));
  for (const l of raw.locations) {
    const rule = LOCATION_RULES.find((r) => r.match.test(l.code));
    if (!rule || rule.kind === 'skip') {
      excluded.push({ entity: 'emplacement', ref: l.code, reason: rule ? 'Modèle BC, sans stock' : 'Code non reconnu' });
      continue;
    }
    const pool = rule.kind === 'consignment' ? customersList : vendorsList;
    const partner = findPartner(l.code, l.name, pool);
    if (partner && rule.kind === 'subcontractor' && /^5/.test(l.code) && !partner.roles.includes('subcontractor')) partner.roles.push('subcontractor');
    if (partner && rule.kind === 'warehouse' && !partner.roles.includes('logistician')) partner.roles.push('logistician');
    if (!partner && ['subcontractor', 'consignment'].includes(rule.kind)) {
      issue('emplacement', l.code, 'location_party_missing', 'info', `Emplacement « ${l.name.trim()} » : partenaire non retrouvé parmi les tiers, à relier.`);
    }
    locations.push({ code: l.code, name: l.name.trim(), kind: rule.kind, party: partner?.code ?? null,
      archived: !!rule.archive, archiveReason: rule.archive ?? null });
  }

  // ------------------------------------------------------------ Stock par emplacement et par lot
  // Avec l'export des écritures ouvertes, chaque article est ventilé par dépôt et par lot. Ce que l'export n'explique pas
  // (écart avec le stock BC, dépôt écarté) va sur l'emplacement d'attente, avec une anomalie. Sans export : tout y va.
  const stock: CleanStockLine[] = [];
  const kept = new Set(locations.map((l) => l.code));
  const entries = new Map<string, RawOpenEntry[]>();
  for (const e of raw.openEntries ?? []) entries.set(e.item, [...(entries.get(e.item) ?? []), e]);
  const known = new Set(items.map((i) => i.legacyRef));
  for (const code of [...entries.keys()]) {
    if (!known.has(code)) { issue('stock', code, 'stock_item_unknown', 'warning', `Écritures ouvertes pour un article absent de BC (${code}) : ignorées.`); entries.delete(code); }
  }
  for (const i of items) {
    if (!(i.stock > 0)) continue;
    const list = (entries.get(i.legacyRef) ?? []).filter((e) => e.qty > 0);
    if (!raw.openEntries) { stock.push({ item: i.legacyRef, location: STOCK_LOCATION, lot: null, qty: i.stock, expires: null, lotDate: null }); continue; }
    const byKey = new Map<string, CleanStockLine>();
    for (const e of list) {
      const location = kept.has(e.location) ? e.location : STOCK_LOCATION;
      if (location !== e.location) issue('stock', i.legacyRef, 'stock_location_excluded', 'warning', `${fr(e.qty)} ${i.unit} dans l'emplacement « ${e.location || 'vide'} », non repris : posé en attente.`);
      const key = `${location}|${e.lot ?? ''}`;
      const cur = byKey.get(key);
      if (cur) { cur.qty = round(cur.qty + e.qty, 4); cur.expires ??= e.expires; cur.lotDate ??= e.lotDate; }
      else byKey.set(key, { item: i.legacyRef, location, lot: e.lot, qty: round(e.qty, 4), expires: e.expires, lotDate: e.lotDate });
    }
    let lines = [...byKey.values()];
    const total = round(lines.reduce((s, l) => s + l.qty, 0), 4);
    const gap = round(i.stock - total, 4);
    if (gap < 0) {
      // L'export compte plus que BC : on ne peut pas savoir quelle ligne est fausse, tout va en attente.
      issue('stock', i.legacyRef, 'stock_split_over', 'warning', `Les écritures ouvertes comptent ${fr(total)} ${i.unit}, BC ${fr(i.stock)} : stock posé en attente, à ventiler.`);
      lines = [{ item: i.legacyRef, location: STOCK_LOCATION, lot: null, qty: i.stock, expires: null, lotDate: null }];
    } else if (gap > 0) {
      if (lines.length) issue('stock', i.legacyRef, 'stock_split_gap', 'warning', `${fr(gap)} ${i.unit} du stock BC absents des écritures ouvertes : posés en attente.`);
      else issue('stock', i.legacyRef, 'stock_split_missing', 'warning', `Aucune écriture ouverte pour ${fr(i.stock)} ${i.unit} en stock dans BC : posés en attente.`);
      const waiting = lines.find((l) => l.location === STOCK_LOCATION && !l.lot);
      if (waiting) waiting.qty = round(waiting.qty + gap, 4);
      else lines.push({ item: i.legacyRef, location: STOCK_LOCATION, lot: null, qty: gap, expires: null, lotDate: null });
    }
    if (i.lotTracked && lines.some((l) => !l.lot && l.location !== STOCK_LOCATION)) {
      issue('stock', i.legacyRef, 'lot_missing', 'info', 'Article suivi par lot, mais une partie du stock BC n\'a pas de n° de lot.');
    }
    stock.push(...lines);
  }

  return { categories, items, stock, boms, parties: [...parties.values()], locations, excluded, issues };
}

/** Facteur pour passer d'une unité de ligne de nomenclature à l'unité de stock du composant, null si incompatibles. */
function unitFactor(from: CleanItem['unit'], to: CleanItem['unit']): number | null {
  if (from === to) return 1;
  const scale: Partial<Record<CleanItem['unit'], [string, number]>> = { g: ['mass', 0.001], kg: ['mass', 1], ml: ['vol', 0.001], l: ['vol', 1] };
  const a = scale[from]; const b = scale[to];
  return a && b && a[0] === b[0] ? a[1] / b[1] : null;
}

function round(n: number, digits: number) { const f = 10 ** digits; return Math.round(n * f) / f; }

function bomLine(component: string, pu: number, unit: CleanItem['unit'], product: string,
  issue: (e: Issue['entity'], r: string, c: string, s: Issue['severity'], m: string) => void): CleanBomLine {
  // Au poids ou au volume : 4 chiffres significatifs (7,9 ml de jus = 0,0079 l), assez fin pour une essence.
  if (unit !== 'u') return { component, qty: Number(pu.toPrecision(4)), unit, scrapPct: 0 };
  if (pu < 1) return { component, qty: round(pu, 6), unit, scrapPct: 0 };
  const whole = Math.round(pu);
  const dev = (pu - whole) / whole * 100;
  if (dev >= 0 && dev <= BOM_MAX_SCRAP_PCT) return { component, qty: whole, unit, scrapPct: round(dev, 2) };
  if (dev < 0 && dev >= -BOM_MAX_SCRAP_PCT) {
    if (dev < -2) issue('nomenclature', product, 'under_consumption', 'info', `${component} : ${fr(round(pu, 4))} consommé par produit, arrondi à ${whole}.`);
    return { component, qty: whole, unit, scrapPct: 0 };
  }
  issue('nomenclature', product, 'odd_quantity', 'info', `${component} : ${fr(round(pu, 4))} par produit, repris tel quel.`);
  return { component, qty: round(pu, 4), unit, scrapPct: 0 };
}

const country = (c: string | null) => (c && /^[A-Za-z]{2}$/.test(c.trim()) ? c.trim().toUpperCase() : null);
const email = (e: string | null) => {
  const first = (e ?? '').split(/[;,\s]+/).find((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  return first ? first.toLowerCase() : null;
};

const STOP = new Set(['Z', 'DEF', 'DEFECTUEUX', 'STOCK', 'CHEZ', 'LA', 'LE', 'DE', 'DU', 'ET', 'SAS', 'SARL', 'SA', 'GROUPE', 'FRANCE', 'TPC']);
function findPartner(code: string, name: string, pool: CleanParty[]): CleanParty | undefined {
  const hint = PARTY_HINTS[code];
  if (hint) return pool.find((p) => normalize(p.name).includes(hint));
  const words = normalize(name).split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
  if (!words.length) return undefined;
  const scored = pool.map((p) => {
    const pn = ` ${normalize(p.name)} `;
    return { p, score: words.filter((w) => pn.includes(` ${w} `)).length };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || Number(a.p.archived) - Number(b.p.archived));
  return scored[0]?.p;
}
