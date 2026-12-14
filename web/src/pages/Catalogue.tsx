import React from 'react';
import { Alert, Badge, Button, EmptyState, Input, PageHeader, Table } from '../design-system/Formule.jsx';
import { api } from '../api';
import { go, type Me } from '../App';

interface Row { sku: string; name: string; kind: string; range_name: string | null; volume: string | null; volume_unit: string | null; list_price?: string | null; active: boolean }
export const KIND: Record<string, string> = { finished: 'Produit fini', component: 'Composant', bulk: 'Vrac', service: 'Service' };

export function Catalogue({ me }: { me: Me }) {
  const [rows, setRows] = React.useState<Row[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [q, setQ] = React.useState('');
  React.useEffect(() => { api<Row[]>('/products').then(setRows).catch((e) => setError(e.message)); }, []);

  const needle = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !needle || r.sku.toLowerCase().includes(needle) || r.name.toLowerCase().includes(needle));
  const columns = [
    { key: 'sku', label: 'Référence', mono: true },
    { key: 'name', label: 'Désignation', primary: true,
      render: (r: Row) => <a className="app-rowlink" href={`#/catalogue/${encodeURIComponent(r.sku)}`}>{r.name}</a> },
    { key: 'kind', label: 'Type', render: (r: Row) => <Badge tone={r.kind === 'finished' ? 'accent' : 'neutral'}>{KIND[r.kind] ?? r.kind}</Badge> },
    { key: 'volume', label: 'Contenance', align: 'right' as const, mono: true, render: (r: Row) => (r.volume ? `${Number(r.volume).toLocaleString('fr-FR')} ${r.volume_unit ?? ''}` : '—') },
  ];

  return (
    <div className="app-page">
      <PageHeader title="Catalogue" description={rows ? `${rows.length.toLocaleString('fr-FR')} articles` : 'Chargement…'} />
      {error && <Alert tone="negative">{error}</Alert>}
      <div className="app-toolbar">
        <Input icon="search" placeholder="Référence ou nom" value={q} aria-label="Rechercher"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQ(e.target.value)} />
      </div>
      <Table columns={columns} rows={shown} rowKey="sku" loading={!rows} density="compact"
        empty={rows?.length === 0
          ? <EmptyState icon="package" title="Aucun article pour l'instant"
              description="Importez votre catalogue depuis un fichier Excel pour le remplir en une fois."
              action={me.permissions.settings === 'edit' ? <Button variant="primary" icon="upload" onClick={() => go('parametres/import')}>Importer le catalogue</Button> : undefined} />
          : <EmptyState icon="search" title="Aucun article ne correspond" description="Essayez une autre référence ou un autre nom." />} />
    </div>
  );
}
