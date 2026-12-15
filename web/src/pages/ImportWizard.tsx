import React from 'react';
import { Alert, Badge, Button, FileUpload, Link, Select, Stepper, Switch, Table, Tabs } from '../design-system/Formule.jsx';
import { api } from '../api';
import { go } from '../App';

// Import du catalogue en trois temps : on lit le fichier et on propose la correspondance des colonnes,
// la personne l'ajuste, on montre ligne par ligne ce qui va se passer, puis elle valide.

interface SheetInfo { name: string; header: string[]; rowCount: number; sample: string[][] }
interface Spec { key: string; label: string; fields: { key: string; label: string; required: boolean }[] }
type Mapping = Record<string, { sheet: string | null; columns: Record<string, number | null> }>;
interface Analysis { sheets: SheetInfo[]; specs: Spec[]; mapping: Mapping }
type Action = 'create' | 'update' | 'unchanged' | 'error';
interface RowResult { spec: string; row: number; key: string; label: string; action: Action; detail?: string }
interface Report { ok: boolean; saved: boolean; rows: RowResult[]; summary: Record<string, Record<Action, number>>; error?: string }

const letter = (i: number): string => (i >= 26 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
const ACTION: Record<Action, { label: string; tone: 'accent' | 'neutral' | 'negative' | 'warning' }> = {
  create: { label: 'Création', tone: 'accent' },
  update: { label: 'Mise à jour', tone: 'warning' },
  unchanged: { label: 'Inchangée', tone: 'neutral' },
  error: { label: 'Erreur', tone: 'negative' },
};
const PLURAL: Record<Action, string> = { create: 'Créations', update: 'Mises à jour', unchanged: 'Inchangées', error: 'Erreurs' };
const signature = (a: Analysis) => 'formule.import.' + JSON.stringify(a.sheets.map((s) => [s.name, s.header]));
const SHOWN = 300;

export function ImportWizard() {
  const [file, setFile] = React.useState<File | null>(null);
  const [analysis, setAnalysis] = React.useState<Analysis | null>(null);
  const [mapping, setMapping] = React.useState<Mapping>({});
  const [report, setReport] = React.useState<Report | null>(null);
  const [step, setStep] = React.useState(0);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [recode, setRecode] = React.useState(false);

  async function pick(files: FileList | File[]) {
    const f = Array.from(files)[0];
    if (!f) return;
    setFile(f); setReport(null); setError(null); setBusy('Lecture du fichier…');
    try {
      const a = await api<Analysis>('/import/catalogue/analyze', { method: 'POST', body: f, contentType: 'application/octet-stream' });
      // Si ce classeur a déjà été importé depuis ce navigateur, on reprend la correspondance choisie la dernière fois.
      const saved = localStorage.getItem(signature(a));
      setAnalysis(a); setMapping(saved ? JSON.parse(saved) : a.mapping); setStep(1);
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  async function run(dryRun: boolean) {
    if (!file || !analysis) return;
    setBusy(dryRun ? 'Vérification ligne par ligne…' : 'Enregistrement…'); setError(null);
    try {
      const q = new URLSearchParams({ mapping: JSON.stringify(mapping), ...(dryRun ? { dryRun: 'true' } : {}), ...(recode ? { recode: 'true' } : {}) });
      const r = await api<Report>(`/import/catalogue?${q}`, { method: 'POST', body: file, contentType: 'application/octet-stream' });
      setReport(r); setStep(r.saved ? 3 : 2);
      if (r.saved) localStorage.setItem(signature(analysis), JSON.stringify(mapping));
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  const restart = () => { setFile(null); setAnalysis(null); setReport(null); setStep(0); setError(null); };

  return (
    <div className="app-stack">
      <Stepper current={step} steps={[
        { label: 'Fichier' }, { label: 'Correspondance des colonnes' }, { label: 'Vérification' }, { label: 'Enregistré' },
      ]} />
      {error && <Alert tone="negative">{error}</Alert>}
      {busy && <Alert tone="info">{busy}</Alert>}

      {step === 0 && <div className="app-stack app-narrow">
        <p className="app-muted">
          Déposez le classeur que vous utilisez aujourd'hui, avec vos propres colonnes. Nous proposons la correspondance
          avec les champs de Formule, vous l'ajustez, puis vous voyez ligne par ligne ce qui sera créé ou modifié avant de valider.
          Réimporter un fichier corrigé ne crée rien en double.{' '}
          <Link href="/modele-import-catalogue.xlsx" download>Télécharger un modèle</Link>
        </p>
        <FileUpload accept=".xlsx" multiple={false} onFiles={pick} title="Déposez votre classeur .xlsx ici" hint="10 Mo maximum." />
      </div>}

      {step === 1 && analysis && mapping.produits?.sheet && <div className="app-recode">
        <Switch label="Donner aux nouveaux articles un code de ma codification" checked={recode} onChange={() => setRecode(!recode)}
          hint={recode
            ? "Chaque nouvel article reçoit un code selon son type (PF-00001, MP-00001…), réglable dans Articles et coûts. Le code de votre fichier devient son « ancienne référence » : il reste cherchable et reconnu dans les prochains imports."
            : "Les articles gardent le code de votre fichier. Activez cette option si vous voulez repartir sur une codification propre sans perdre vos anciens codes."} />
      </div>}
      {step === 1 && analysis && <MappingStep analysis={analysis} mapping={mapping} onChange={setMapping} fileName={file?.name ?? ''}
        onBack={restart} onNext={() => run(true)} busy={!!busy} />}

      {step >= 2 && report && analysis && <Preview report={report} specs={analysis.specs}
        onBack={() => { setStep(1); setReport(null); }} onSave={() => run(false)} onRestart={restart} busy={!!busy} />}
    </div>
  );
}

// ------------------------------------------------------------------ Étape 2 : correspondance
function MappingStep({ analysis, mapping, onChange, fileName, onBack, onNext, busy }: {
  analysis: Analysis; mapping: Mapping; onChange: (m: Mapping) => void; fileName: string; onBack: () => void; onNext: () => void; busy: boolean;
}) {
  const sheetOf = (name: string | null) => analysis.sheets.find((s) => s.name === name);
  const missing = analysis.specs.flatMap((spec) => {
    const m = mapping[spec.key];
    return m?.sheet ? spec.fields.filter((f) => f.required && (m.columns[f.key] ?? null) === null).map((f) => `${spec.label} : ${f.label}`) : [];
  });
  const anything = analysis.specs.some((s) => mapping[s.key]?.sheet);

  function setSheet(spec: Spec, sheet: string) {
    const next = { ...mapping };
    // Une feuille ne sert qu'à un type de données : si elle était prise ailleurs, on l'y retire.
    if (sheet) for (const k of Object.keys(next)) if (next[k]!.sheet === sheet) next[k] = { sheet: null, columns: {} };
    const proposed = analysis.mapping[spec.key]?.sheet === sheet ? analysis.mapping[spec.key]!.columns : {};
    next[spec.key] = { sheet: sheet || null, columns: sheet ? { ...proposed } : {} };
    onChange(next);
  }
  const setColumn = (spec: Spec, field: string, value: string) =>
    onChange({ ...mapping, [spec.key]: { ...mapping[spec.key]!, columns: { ...mapping[spec.key]!.columns, [field]: value === '' ? null : Number(value) } } });

  return (
    <div className="app-stack">
      <p className="app-muted">
        <strong>{fileName}</strong> contient {analysis.sheets.length} feuille{analysis.sheets.length > 1 ? 's' : ''}.
        Pour chaque type de données, choisissez la feuille, puis la colonne qui correspond à chaque champ.
        Un champ sans colonne garde la valeur déjà enregistrée.
      </p>
      {analysis.specs.map((spec) => {
        const m = mapping[spec.key] ?? { sheet: null, columns: {} };
        const sheet = sheetOf(m.sheet);
        return (
          <section key={spec.key} className="app-section">
            <div className="app-sectionhead">
              <h2 className="fm-text-heading">{spec.label}</h2>
              <div className="app-sheetpick">
                <Select aria-label={`Feuille pour ${spec.label}`} value={m.sheet ?? ''}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSheet(spec, e.target.value)}
                  options={[{ value: '', label: 'Ne pas importer' }, ...analysis.sheets.map((s) => ({ value: s.name, label: `Feuille « ${s.name} » (${s.rowCount} lignes)` }))]} />
              </div>
            </div>
            {sheet && <Table density="compact" rowKey="key" rows={spec.fields} className="app-mapping" columns={[
              { key: 'label', label: 'Champ Formule', primary: true, render: (f: Spec['fields'][number]) =>
                <span className="app-row">{f.label}{f.required && <Badge tone={(m.columns[f.key] ?? null) === null ? 'warning' : 'neutral'}>Obligatoire</Badge>}</span> },
              { key: 'column', label: 'Colonne de votre fichier', render: (f: Spec['fields'][number]) =>
                <Select aria-label={`Colonne pour ${f.label}`} value={m.columns[f.key] == null ? '' : String(m.columns[f.key])}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setColumn(spec, f.key, e.target.value)}
                  options={[{ value: '', label: 'Aucune colonne' }, ...sheet.header.map((h, i) => ({ value: String(i), label: `${letter(i)} · ${h || '(sans titre)'}` }))]} /> },
              { key: 'sample', label: 'Exemples du fichier', render: (f: Spec['fields'][number]) => {
                const i = m.columns[f.key];
                const values = i === null || i === undefined ? [] : sheet.sample.map((r) => r[i]).filter(Boolean).slice(0, 3);
                return values.length ? <span className="app-mono app-muted app-ellipsis">{values.join(' · ')}</span> : <span className="app-muted">—</span>;
              } },
            ]} />}
          </section>
        );
      })}
      {missing.length > 0 && <Alert tone="warning" title="Colonnes obligatoires à choisir">{missing.join(' ; ')}</Alert>}
      <div className="app-actions">
        <Button onClick={onBack}>Changer de fichier</Button>
        <Button variant="primary" iconRight="arrow-right" disabled={busy || missing.length > 0 || !anything} onClick={onNext}>Vérifier les lignes</Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Étape 3 : aperçu détaillé
function Preview({ report, specs, onBack, onSave, onRestart, busy }: {
  report: Report; specs: Spec[]; onBack: () => void; onSave: () => void; onRestart: () => void; busy: boolean;
}) {
  const present = specs.filter((s) => report.summary[s.key]);
  const errors = report.rows.filter((r) => r.action === 'error').length;
  const [spec, setSpec] = React.useState(errors ? report.rows.find((r) => r.action === 'error')!.spec : present[0]?.key ?? '');
  const [filter, setFilter] = React.useState<'all' | Action>(errors ? 'error' : 'all');
  const rows = report.rows.filter((r) => r.spec === spec && (filter === 'all' || r.action === filter));
  const total = (a: Action) => Object.values(report.summary).reduce((n, s) => n + s[a], 0);
  const sum = report.summary[spec];

  return (
    <div className="app-stack">
      {report.saved
        ? <Alert tone="positive" title="Import enregistré" action={<Button onClick={() => go('catalogue')}>Voir le catalogue</Button>}>
            {total('create')} création{total('create') > 1 ? 's' : ''} et {total('update')} mise{total('update') > 1 ? 's' : ''} à jour enregistrées.</Alert>
        : errors
          ? <Alert tone="negative" title={`${errors} ligne${errors > 1 ? 's' : ''} à corriger`}>Rien n'a été enregistré. Corrigez le fichier ou la correspondance, puis vérifiez à nouveau.</Alert>
          : <Alert tone="info" title="Tout est prêt">Rien n'est encore enregistré. Parcourez les lignes, puis enregistrez.</Alert>}

      <Table density="compact" rowKey="key" rows={present} columns={[
        { key: 'label', label: 'Données', primary: true, render: (s: Spec) => s.label },
        ...(['create', 'update', 'unchanged', 'error'] as Action[]).map((a) => ({
          key: a, label: PLURAL[a],
          align: 'right' as const, mono: true,
          render: (s: Spec) => { const n = report.summary[s.key]![a]; return n ? (a === 'error' ? <Badge tone="negative">{n}</Badge> : n.toLocaleString('fr-FR')) : <span className="app-muted">0</span>; },
        })),
      ]} />

      <Tabs label="Type de données" value={spec} onChange={(id: string) => { setSpec(id); setFilter('all'); }}
        items={present.map((s) => ({ id: s.key, label: s.label }))} />
      {sum && <div className="app-row">
        {(['all', 'create', 'update', 'unchanged', 'error'] as const).filter((a) => a === 'all' || sum[a]).map((a) =>
          <Button key={a} size="sm" variant={filter === a ? 'primary' : 'ghost'} onClick={() => setFilter(a)}>
            {a === 'all' ? `Toutes (${Object.values(sum).reduce((x, y) => x + y, 0)})` : `${PLURAL[a]} (${sum[a]})`}
          </Button>)}
      </div>}
      <Table density="compact" rowKey={(r: RowResult) => `${r.row}-${r.key}`} rows={rows.slice(0, SHOWN)} columns={[
        { key: 'row', label: 'Ligne', align: 'right' as const, mono: true },
        { key: 'key', label: 'Élément', mono: true },
        { key: 'label', label: 'Valeur', primary: true },
        { key: 'action', label: 'Résultat', render: (r: RowResult) => <Badge tone={ACTION[r.action].tone}>{ACTION[r.action].label}</Badge> },
        { key: 'detail', label: 'Détail', render: (r: RowResult) => r.detail ?? '' },
      ]} />
      {rows.length > SHOWN && <p className="app-muted">{SHOWN} premières lignes affichées sur {rows.length}.</p>}

      <div className="app-actions">
        {report.saved
          ? <Button onClick={onRestart}>Importer un autre fichier</Button>
          : <>
              <Button icon="chevron-left" onClick={onBack}>Modifier la correspondance</Button>
              <Button variant="primary" disabled={busy || errors > 0} onClick={onSave}>Enregistrer l'import</Button>
            </>}
      </div>
    </div>
  );
}
