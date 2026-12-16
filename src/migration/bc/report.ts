// Rapport d'une reprise : un résumé lisible (Markdown) et un classeur de travail pour la marque
// (anomalies à corriger, articles nettoyés, nomenclatures, tiers, emplacements, ce qui est écarté).
import { makeXlsx, type Cell } from '../../import/xlsx-write.js';
import type { RunReport } from './load.js';
import type { CleanDataset, RawDataset } from './types.js';

const KIND_FR: Record<string, string> = {
  finished: 'Produit fini', kit: 'Coffret', bulk: 'Vrac', raw_material: 'Matière première', packaging: 'Conditionnement',
  marketing: 'Objet marketing', service: 'Service',
};
const SEV_FR = { error: 'À corriger', warning: 'À vérifier', info: 'Pour info' } as const;
const CONF_FR = { sure: 'Sûre (2 OF concordants)', probable: 'Probable (1 seul OF)', to_check: 'À vérifier (OF différents)' } as const;

export function markdownReport(raw: RawDataset, data: CleanDataset, run: RunReport): string {
  const n = (x: number) => x.toLocaleString('fr-FR');
  const byKind = Object.entries(data.items.reduce<Record<string, { all: number; active: number }>>((acc, i) => {
    const k = (acc[i.kind] ??= { all: 0, active: 0 }); k.all++; if (!i.archived) k.active++; return acc;
  }, {})).sort((a, b) => b[1].all - a[1].all);
  const codes = Object.entries(data.issues.reduce<Record<string, { sev: string; n: number; entity: string }>>((acc, i) => {
    const k = (acc[i.code] ??= { sev: i.severity, n: 0, entity: i.entity }); k.n++; return acc;
  }, {})).sort((a, b) => ['error', 'warning', 'info'].indexOf(a[1].sev) - ['error', 'warning', 'info'].indexOf(b[1].sev) || b[1].n - a[1].n);
  const conf = (c: keyof typeof CONF_FR) => data.boms.filter((b) => b.confidence === c).length;
  const okAll = run.controls.every((c) => c.ok);

  return [
    `# Reprise Business Central : ${run.mode === 'dry_run' ? 'essai à blanc' : 'chargement'}`,
    '',
    `Extraction du ${raw.extractedAt}. ${okAll ? 'Tous les contrôles sont justes.' : 'Au moins un contrôle est faux : voir ci-dessous.'}`,
    '',
    '## Contrôles chiffrés',
    '',
    '| Contrôle | Attendu | Obtenu | |',
    '|---|---:|---:|---|',
    ...run.controls.map((c) => `| ${c.label} | ${typeof c.expected === 'number' ? n(c.expected) : c.expected} | ${typeof c.actual === 'number' ? n(c.actual) : c.actual} | ${c.ok ? 'OK' : '**ÉCART**'} |`),
    '',
    '## Articles par type',
    '',
    '| Type | Repris | Dont actifs | Dont archivés |',
    '|---|---:|---:|---:|',
    ...byKind.map(([k, v]) => `| ${KIND_FR[k] ?? k} | ${n(v.all)} | ${n(v.active)} | ${n(v.all - v.active)} |`),
    '',
    raw.bcBoms ? '## Nomenclatures BC (classeur déposé)' : '## Nomenclatures déduites des OF',
    '',
    raw.bcBoms
      ? `${n(data.boms.length)} nomenclatures, ${n(data.boms.reduce((s, b) => s + b.lines.length, 0))} lignes : ${n(conf('sure'))} reprises telles quelles, ${n(conf('to_check'))} à vérifier (unités), ${n(data.excluded.filter((e) => e.entity === 'nomenclature').length)} écartées.`
      : `${n(data.boms.length)} nomenclatures, ${n(data.boms.reduce((s, b) => s + b.lines.length, 0))} lignes : ${n(conf('sure'))} sûres, ${n(conf('probable'))} probables, ${n(conf('to_check'))} à vérifier.`,
    '',
    '## Tiers et emplacements',
    '',
    `${n(data.parties.length)} tiers (${n(data.parties.filter((p) => !p.archived).length)} actifs), ${n(data.locations.length)} emplacements repris, ${n(data.excluded.filter((e) => e.entity === 'emplacement').length)} écartés.`,
    '',
    `## Anomalies (${n(run.issues.error)} à corriger, ${n(run.issues.warning)} à vérifier, ${n(run.issues.info)} pour info)`,
    '',
    '| Gravité | Domaine | Anomalie | Nombre | Exemple |',
    '|---|---|---|---:|---|',
    ...codes.map(([code, v]) => {
      const ex = data.issues.find((i) => i.code === code)!;
      return `| ${SEV_FR[v.sev as keyof typeof SEV_FR]} | ${v.entity} | ${code} | ${n(v.n)} | ${ex.ref} : ${ex.message.replace(/\|/g, '/')} |`;
    }),
    '',
    `Nombres : ${Object.entries(run.counts).map(([k, v]) => `${k} ${n(v)}`).join(', ')}.`,
    '',
  ].join('\n');
}

export function workbook(data: CleanDataset): Buffer {
  const yes = (b: boolean) => (b ? 'oui' : '');
  const sheets: Record<string, Cell[][]> = {
    'Anomalies': [['Gravité', 'Domaine', 'Code BC', 'Anomalie', 'Détail'],
      ...[...data.issues].sort((a, b) => ['error', 'warning', 'info'].indexOf(a.severity) - ['error', 'warning', 'info'].indexOf(b.severity))
        .map((i) => [SEV_FR[i.severity], i.entity, i.ref, i.code, i.message])],
    'Articles': [['Code BC', 'Libellé', 'Type', 'Catégorie', 'Gamme', 'Unité de stock', 'Contenance', 'Unité contenance', 'EAN', 'EAN imprimé',
      'Marqueurs', 'Suivi par lot', 'Stock BC', 'Archivé', 'Raison'],
      ...data.items.map((i) => [i.legacyRef, i.name, KIND_FR[i.kind], i.category, i.range, i.unit, i.volume, i.volumeUnit, i.ean, i.printedEan,
        i.flags.join(', '), yes(i.lotTracked), i.stock, yes(i.archived), i.archiveReason])],
    'Nomenclatures': [['Produit', 'Composant', 'Quantité par produit', 'Unité', 'Perte %', 'Façon €/produit', 'Confiance', 'Origine'],
      ...data.boms.flatMap((b) => b.lines.map((l) => [b.product, l.component, l.qty, l.unit, l.scrapPct, b.processingCost || null, b.source.startsWith('Nomenclature BC') ? (b.confidence === 'sure' ? 'Reprise de BC' : 'À vérifier (unités)') : CONF_FR[b.confidence], b.source]))],
    'Tiers': [['Code', 'Nom', 'Rôles', 'Canal', 'Pays', 'E-mail', 'Archivé', 'Raison'],
      ...data.parties.map((p) => [p.code, p.name, p.roles.join(', '), p.channel, p.country, p.email, yes(p.archived), p.archiveReason])],
    'Emplacements': [['Code', 'Nom', 'Type', 'Partenaire', 'Archivé', 'Raison'],
      ...data.locations.map((l) => [l.code, l.name, l.kind, l.party, yes(l.archived), l.archiveReason])],
    'Catégories': [['Code', 'Nom', 'Famille'], ...data.categories.map((c) => [c.code, c.name, c.family])],
    'Écartés': [['Domaine', 'Code', 'Raison'], ...data.excluded.map((e) => [e.entity, e.ref, e.reason])],
  };
  return makeXlsx(sheets);
}
