import React from 'react';
import { Alert, Badge, Button, Checkbox, EmptyState, Input, PageHeader, Table, Tabs } from '../design-system/Formule.jsx';
import { ArticlePanel } from '../components/ArticlePanel';
import { KINDS, kindLabel, kindTone } from '../kinds';
import { api } from '../api';
import { go, type Me } from '../App';

interface Row { sku: string; legacy_ref?: string | null; name: string; kind: string; range_name: string | null; volume: string | null; volume_unit: string | null; list_price?: string | null; active: boolean; archived_at?: string | null; archive_reason?: string | null }

export function Catalogue({ me }: { me: Me }) {
  const [rows, setRows] = React.useState<Row[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [q, setQ] = React.useState('');
  const [type, setType] = React.useState('all');
  const [creating, setCreating] = React.useState(false);
  // Les articles archivés (reprise : bloqués ou sans mouvement depuis 24 mois) restent consultables mais masqués par défaut.
  const [withArchived, setWithArchived] = React.useState(false);
  const load = () => api<Row[]>('/products').then(setRows).catch((e) => setError(e.message));
  React.useEffect(() => { void load(); }, []);

  const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const words = fold(q).split(/\s+/).filter(Boolean);
  const archivedCount = (rows ?? []).filter((r) => r.archived_at).length;
  const visible = (rows ?? []).filter((r) => withArchived || !r.archived_at);
  const ofType = visible.filter((r) => type === 'all' || r.kind === type);
  const shown = ofType.filter((r) => words.every((w) => fold(`${r.sku} ${r.legacy_ref ?? ''} ${r.name}`).includes(w)));
  const counts = Object.fromEntries(KINDS.map((k) => [k.id, visible.filter((r) => r.kind === k.id).length]));
  const canCreate = me.permissions.production === 'edit' || me.permissions.purchasing === 'edit';
  const columns = [
    { key: 'sku', label: 'Code', mono: true, render: (r: Row) => <span className="app-stack-tight"><span>{r.sku}</span>{r.legacy_ref && r.legacy_ref !== r.sku && <span className="app-muted app-small">anc. {r.legacy_ref}</span>}</span> },
    { key: 'name', label: 'Désignation', primary: true,
      render: (r: Row) => <span className="app-row">
        <a className="app-rowlink" href={`#/catalogue/${encodeURIComponent(r.sku)}`}>{r.name}</a>
        {r.archived_at && <span title={r.archive_reason ?? undefined}><Badge tone="neutral">Archivé</Badge></span>}
      </span> },
    { key: 'kind', label: 'Type', render: (r: Row) => <Badge tone={kindTone(r.kind)}>{kindLabel(r.kind)}</Badge> },
    { key: 'volume', label: 'Contenance', align: 'right' as const, mono: true, render: (r: Row) => (r.volume ? `${Number(r.volume).toLocaleString('fr-FR')} ${r.volume_unit ?? ''}` : '—') },
  ];

  return (
    <div className="app-page">
      <PageHeader title="Catalogue" description={rows ? `${(rows.length - archivedCount).toLocaleString('fr-FR')} articles actifs${archivedCount ? `, ${archivedCount.toLocaleString('fr-FR')} archivés` : ''}` : 'Chargement…'}
        actions={canCreate ? <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>Nouvel article</Button> : undefined} />
      {error && <Alert tone="negative">{error}</Alert>}
      <Tabs label="Types d'article" value={type} onChange={setType} items={[
        { id: 'all', label: 'Tous' },
        ...KINDS.filter((k) => counts[k.id]).map((k) => ({ id: k.id, label: `${k.plural} (${counts[k.id]})` })),
      ]} />
      <div className="app-toolbar">
        <Input icon="search" placeholder="Code, mot de la désignation…" value={q} aria-label="Rechercher"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQ(e.target.value)} />
        {archivedCount > 0 && <Checkbox label={`Afficher les archivés (${archivedCount})`} checked={withArchived}
          onChange={() => setWithArchived(!withArchived)} />}
      </div>
      <Table columns={columns} rows={shown} rowKey="sku" loading={!rows} density="compact"
        empty={rows?.length === 0
          ? <EmptyState icon="package" title="Aucun article pour l'instant"
              description="Importez votre catalogue depuis un fichier Excel pour le remplir en une fois."
              action={<div className="app-row">
                {canCreate && <Button icon="plus" onClick={() => setCreating(true)}>Créer un article</Button>}
                {me.permissions.settings === 'edit' && <Button variant="primary" icon="upload" onClick={() => go('parametres/import')}>Importer le catalogue</Button>}
              </div>} />
          : <EmptyState icon="search" title="Aucun article ne correspond" description="Essayez une autre référence ou un autre nom." />} />
      {creating && <ArticlePanel canPrice={me.permissions.purchasing === 'edit'} onClose={() => setCreating(false)}
        onSaved={(a) => { setCreating(false); go(`catalogue/${encodeURIComponent(a.sku)}`); }} />}
    </div>
  );
}
