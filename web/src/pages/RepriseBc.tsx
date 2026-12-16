import React from 'react';
import { Alert, Badge, Button, Checkbox, FileUpload, Table } from '../design-system/Formule.jsx';
import { api } from '../api';

// Paramètres > Reprise BC : la copie de Business Central en deux clics, essai à blanc puis chargement.
interface Control { label: string; expected: number | string; actual: number | string; ok: boolean }
interface Job {
  mode: 'dry_run' | 'load'; by: string; startedAt: string; finishedAt: string | null; running: boolean; error: string | null;
  controls?: Control[]; issues?: { error: number; warning: number; info: number }; extracted?: Record<string, number>; markdown?: string; allOk?: boolean;
}
interface EntriesFile { name: string; by: string; at: string; rows: number; lines: number; skipped: number; items: number; withLot: number; locations: number; hasExpiry: boolean }
interface BomsFile { name: string; by: string; at: string; boms: number; lines: number; links: number; orphans: number; skipped: number }
interface State {
  brand: { slug: string; name: string }; job: (Job & { withFile?: boolean; fileChanged?: boolean; bomsChanged?: boolean }) | null;
  file: EntriesFile | null; boms: BomsFile | null;
}

const fmt = (v: number | string) => (typeof v === 'number' ? v.toLocaleString('fr-FR') : v);

export function RepriseBc({ onChanged }: { onChanged: () => void }) {
  const [s, setS] = React.useState<State | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState(false);
  const load = React.useCallback(() => api<State>('/reprise-bc').then(setS).catch((e) => setError(e.message)), []);
  React.useEffect(() => { void load(); }, [load]);
  // Pendant une reprise, l'écran se met à jour toutes les 2 secondes.
  React.useEffect(() => {
    if (!s?.job?.running) return;
    const t = setTimeout(() => { void load().then(() => onChanged()); }, 2000);
    return () => clearTimeout(t);
  }, [s, load, onChanged]);
  const start = (mode: 'dry_run' | 'load') => {
    setError(null); setConfirm(false);
    api('/reprise-bc/run', { json: { mode } }).then(load).catch((e) => setError(e.message));
  };
  const [busy, setBusy] = React.useState(false);
  const upload = (path: string) => (files: File[] | FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setError(null); setBusy(true);
    api(`/reprise-bc/${path}?${new URLSearchParams({ name: f.name })}`, { method: 'POST', body: f, contentType: 'application/octet-stream' })
      .then(load).catch((e) => setError(e.message)).finally(() => setBusy(false));
  };
  const forget = (path: string) => () => { setError(null); api(`/reprise-bc/${path}`, { method: 'DELETE' }).then(load).catch((e) => setError(e.message)); };
  if (!s) return error ? <Alert tone="negative">{error}</Alert> : null;
  const j = s.job;
  const dryOk = j && !j.running && j.mode === 'dry_run' && j.allOk && !j.fileChanged && !j.bomsChanged;

  return (
    <div className="app-stack">
      <Alert tone="info" title="Comment ça marche">
        L'outil lit la copie de Business Central (BC Explorer), sans jamais rien y modifier, nettoie les données
        (types d'articles, unités, contenances, EAN, archivage des fiches inactives depuis 24 mois) et les range dans la marque
        « {s.brand.name} ». Commencez toujours par un <strong>essai à blanc</strong> : il fait tout le travail et les vérifications,
        puis annule. Si tous les contrôles sont justes, le bouton de chargement s'active. Vous pouvez relancer autant de fois que
        nécessaire : ce qui n'a pas changé n'est pas réécrit.
      </Alert>
      {error && <Alert tone="negative">{error}</Alert>}

      <section className="app-section">
        <div className="app-sectionhead">
          <h2 className="fm-text-heading">Stock par dépôt et par lot</h2>
        </div>
        <p className="app-muted">
          La copie de BC donne le stock total de chaque article, sans dépôt ni lot. Pour les avoir, déposez l'export BC
          « Écritures comptables article » filtré sur <strong>Ouvert = Oui</strong> (Partager &gt; Ouvrir dans Excel).
          Sans ce fichier, tout le stock va sur l'emplacement d'attente « Stock BC à ventiler ». Ce qui ne colle pas
          avec le stock BC va aussi en attente et apparaît dans les anomalies.
        </p>
        {s.file
          ? <Alert tone="positive" title={s.file.name}>
              {fmt(s.file.lines)} lignes en stock pour {fmt(s.file.items)} articles, {fmt(s.file.locations)} emplacements,
              {' '}{fmt(s.file.withLot)} lignes avec un n° de lot{s.file.skipped ? ` (${fmt(s.file.skipped)} lignes sans quantité ignorées)` : ''}.
              {!s.file.hasExpiry && ' Pas de colonne « Date d\'expiration » : les lots seront repris sans date de péremption.'}
              {' '}Déposé par {s.file.by} le {new Date(s.file.at).toLocaleString('fr-FR')}.
            </Alert>
          : <Alert tone="warning">Aucun fichier déposé : le stock ne sera pas ventilé par dépôt ni par lot.</Alert>}
        {!j?.running && (busy ? <p className="app-muted">Lecture du fichier…</p>
          : <FileUpload accept=".xlsx" multiple={false} onFiles={upload('open-entries')}
              title={s.file ? 'Remplacer par un autre export (.xlsx)' : "Déposez l'export des écritures ouvertes (.xlsx)"} hint="10 Mo maximum." />)}
        {s.file && !j?.running && <div className="app-row"><Button variant="ghost" onClick={forget('open-entries')}>Retirer le fichier</Button></div>}
      </section>

      <section className="app-section">
        <div className="app-sectionhead">
          <h2 className="fm-text-heading">Nomenclatures de production</h2>
        </div>
        <p className="app-muted">
          Sans fichier, les nomenclatures sont déduites des deux derniers ordres de fabrication de chaque article. Déposez le
          classeur des nomenclatures BC (lignes de nomenclature et lien article → nomenclature) pour reprendre les vraies
          nomenclatures de BC à la place. Les nomenclatures rattachées à aucun article sont écartées et listées dans les anomalies.
        </p>
        {s.boms
          ? <Alert tone="positive" title={s.boms.name}>
              {fmt(s.boms.boms)} nomenclatures, {fmt(s.boms.lines)} lignes, {fmt(s.boms.links)} articles rattachés
              {s.boms.orphans ? `, ${fmt(s.boms.orphans)} nomenclatures sans article (écartées)` : ''}.
              {' '}Déposé par {s.boms.by} le {new Date(s.boms.at).toLocaleString('fr-FR')}.
            </Alert>
          : <Alert tone="info">Aucun fichier déposé : les nomenclatures seront déduites des ordres de fabrication.</Alert>}
        {!j?.running && !busy && <FileUpload accept=".xlsx" multiple={false} onFiles={upload('boms')}
          title={s.boms ? 'Remplacer par un autre classeur (.xlsx)' : 'Déposez le classeur des nomenclatures BC (.xlsx)'} hint="10 Mo maximum." />}
        {s.boms && !j?.running && <div className="app-row"><Button variant="ghost" onClick={forget('boms')}>Retirer le fichier</Button></div>}
      </section>

      <div className="app-row">
        <Button variant="primary" icon="circle-check" disabled={!!j?.running} onClick={() => start('dry_run')}>
          {j?.running && j.mode === 'dry_run' ? 'Essai en cours…' : 'Lancer un essai à blanc'}
        </Button>
        {dryOk && <>
          <Checkbox label={`Je veux charger ces données dans « ${s.brand.name} »`} checked={confirm} onChange={() => setConfirm(!confirm)} />
          <Button icon="download" disabled={!confirm} onClick={() => start('load')}>Charger pour de vrai</Button>
        </>}
      </div>

      {j && <section className="app-section">
        <div className="app-sectionhead">
          <h2 className="fm-text-heading">{j.mode === 'dry_run' ? 'Dernier essai à blanc' : 'Dernier chargement'}</h2>
          <span className="app-muted">
            lancé par {j.by} le {new Date(j.startedAt).toLocaleString('fr-FR')}
            {j.running ? ' · en cours (1 à 3 minutes)…' : ''}
          </span>
        </div>
        {!j.running && j.mode === 'dry_run' && j.bomsChanged &&
          <Alert tone="warning">Le fichier des nomenclatures a changé depuis cet essai : relancez un essai à blanc avant de charger.</Alert>}
        {!j.running && j.mode === 'dry_run' && j.fileChanged &&
          <Alert tone="warning">Le fichier des écritures a changé depuis cet essai : relancez un essai à blanc avant de charger.</Alert>}
        {j.error && <Alert tone="negative" title="La reprise s'est arrêtée">{j.error}</Alert>}
        {j.controls && <>
          {j.allOk
            ? <Alert tone="positive">{j.mode === 'load'
                ? `Chargé : tous les contrôles sont justes. Choisissez « ${s.brand.name} » dans le menu des marques pour voir le résultat.`
                : 'Tous les contrôles sont justes : vous pouvez charger.'}</Alert>
            : <Alert tone="warning">Au moins un contrôle est faux : rien ne peut être chargé tant qu'il n'est pas expliqué.</Alert>}
          <p className="app-muted">
            Lu dans BC : {Object.entries(j.extracted ?? {}).map(([k, v]) => `${fmt(v)} ${k.replace('_', ' ')}`).join(', ')}.
            Anomalies : {j.issues!.error} à corriger, {j.issues!.warning} à vérifier, {j.issues!.info} pour info.
          </p>
          <Table density="compact" rowKey="label" rows={j.controls} columns={[
            { key: 'label', label: 'Contrôle', primary: true },
            { key: 'expected', label: 'Attendu', align: 'right' as const, mono: true, render: (c: Control) => fmt(c.expected) },
            { key: 'actual', label: 'Obtenu', align: 'right' as const, mono: true, render: (c: Control) => fmt(c.actual) },
            { key: 'ok', label: '', render: (c: Control) => <Badge tone={c.ok ? 'positive' : 'negative'}>{c.ok ? 'OK' : 'Écart'}</Badge> },
          ]} />
          <div className="app-row">
            <a href="/reprise-bc/anomalies.xlsx"><Button icon="download">Télécharger les anomalies (Excel)</Button></a>
          </div>
          <details><summary>Rapport complet</summary><pre className="app-small">{j.markdown}</pre></details>
        </>}
      </section>}
    </div>
  );
}
