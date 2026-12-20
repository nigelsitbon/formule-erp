import React from 'react';
import { Alert, Badge, Button, DataList, EmptyState, FileUpload, Input, PageHeader, Select, Stat, Table, Tabs, Textarea } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { api, qty } from '../api';
import { go, type Me } from '../App';

// Stock : niveaux par emplacement et lot, écarts mis de côté, échanges avec les logisticiens, rapprochements de stock.
//
//   #/stock                          niveaux de stock
//   #/stock/ecarts                   écarts à vérifier (BL partis en partie)
//   #/stock/fichiers[/id]            fichiers échangés avec les dépôts, erreurs à traiter
//   #/stock/rapprochements[/RS-…]    état de stock du dépôt comparé à l'ERP, écarts à régler
//   #/stock/depots[/CODE]            connecteur de chaque dépôt, correspondance des codes, dépôt manuel d'un fichier

type Tone = 'neutral' | 'accent' | 'warning' | 'positive' | 'negative';
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString('fr-FR') : '—');
// Fichiers des dépôts : UTF-8 ou Latin-1 (SABEX de Le Roy). Même règle que le serveur (src/logistics/format.ts).
const decode = (buf: ArrayBuffer) => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('latin1').decode(buf); }
};
const dateTime = (d: string | null | undefined) => (d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

const TABS = [
  { id: 'niveaux', slug: '', label: 'Niveaux' },
  { id: 'ecarts', slug: 'ecarts', label: 'Écarts à vérifier' },
  { id: 'fichiers', slug: 'fichiers', label: 'Échanges dépôts' },
  { id: 'rapprochements', slug: 'rapprochements', label: 'Rapprochements' },
  { id: 'depots', slug: 'depots', label: 'Dépôts' },
];

export function Stock({ me, route }: { me: Me; route: string[] }) {
  if (route[1] === 'fichiers' && route[2]) return <MessagePage me={me} id={route[2]} />;
  if (route[1] === 'rapprochements' && route[2]) return <CountPage me={me} number={route[2]} />;
  if (route[1] === 'depots' && route[2]) return <ConnectorPage me={me} code={route[2]} />;
  const tab = TABS.find((t) => t.slug === (route[1] ?? ''))?.id ?? 'niveaux';
  return (
    <div className="app-page">
      <PageHeader title="Stock" description="Ce qu'il y a dans chaque dépôt, lot par lot, et ce qu'en disent les logisticiens." />
      <Tabs label="Stock" value={tab} onChange={(id) => go(`stock${TABS.find((t) => t.id === id)!.slug ? `/${TABS.find((t) => t.id === id)!.slug}` : ''}`)}
        items={TABS.map(({ id, label }) => ({ id, label }))} />
      {tab === 'niveaux' && <Levels />}
      {tab === 'ecarts' && <Gaps />}
      {tab === 'fichiers' && <Messages />}
      {tab === 'rapprochements' && <Counts />}
      {tab === 'depots' && <Connectors me={me} />}
    </div>
  );
}

// ------------------------------------------------------------------ Niveaux
interface Level { sku: string; name: string; location: string; lot: string | null; qty: string }
function Levels() {
  const [rows, setRows] = React.useState<Level[] | null>(null);
  const [q, setQ] = React.useState('');
  const [loc, setLoc] = React.useState('');
  React.useEffect(() => { api<Level[]>('/stock').then(setRows); }, []);
  const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const locations = [...new Set((rows ?? []).map((r) => r.location))].sort();
  const shown = (rows ?? []).filter((r) => (!loc || r.location === loc) && (!q || fold(`${r.sku} ${r.name} ${r.lot ?? ''}`).includes(fold(q))));
  return (
    <Table density="compact" rowKey={(r: Level) => `${r.sku}|${r.location}|${r.lot}`} rows={shown} loading={!rows}
      toolbar={<div className="app-toolbar">
        <Input icon="search" aria-label="Rechercher" placeholder="Code, désignation ou lot" value={q} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQ(e.target.value)} />
        <Select aria-label="Emplacement" value={loc} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setLoc(e.target.value)}
          options={[{ value: '', label: 'Tous les emplacements' }, ...locations.map((l) => ({ value: l, label: l }))]} />
      </div>}
      empty={<EmptyState icon="layout-grid" title="Aucun stock" description="Le stock apparaît avec les réceptions, les fabrications et les inventaires." />}
      columns={[
        { key: 'sku', label: 'Code', mono: true, render: (r: Level) => <a className="app-rowlink" href={`#/catalogue/${r.sku}`}>{r.sku}</a> },
        { key: 'name', label: 'Désignation', primary: true },
        { key: 'location', label: 'Emplacement', mono: true },
        { key: 'lot', label: 'Lot', mono: true, render: (r: Level) => r.lot ?? '—' },
        { key: 'qty', label: 'Quantité', align: 'right' as const, mono: true, render: (r: Level) => qty(r.qty) },
      ]} />
  );
}

// ------------------------------------------------------------------ Écarts à vérifier
interface Gap { shipment: string; order_number: string; customer_name: string; sku: string; name: string; lot: string | null; qty: string; reason: string; confirmed_at: string; location: string }
function Gaps() {
  const [rows, setRows] = React.useState<Gap[] | null>(null);
  React.useEffect(() => { api<Gap[]>('/stock/gaps').then(setRows); }, []);
  return (
    <div className="app-stack">
      <p className="app-muted">Ce qui devait partir et n'est pas parti, sans cause connue. Ce stock n'est plus vendable tant que l'écart n'est pas réglé, depuis la commande.</p>
      <Table density="compact" rowKey={(r: Gap) => `${r.shipment}|${r.sku}|${r.lot}`} rows={rows ?? []} loading={!rows}
        empty={<EmptyState icon="circle-check" title="Aucun écart à vérifier" description="Tout ce qui a été demandé au dépôt est parti, ou les écarts ont été réglés." />}
        columns={[
          { key: 'shipment', label: 'BL', mono: true, render: (r: Gap) => <a className="app-rowlink" href={`#/ventes/${r.order_number}`}>{r.shipment}</a> },
          { key: 'customer_name', label: 'Client' },
          { key: 'name', label: 'Article', primary: true, render: (r: Gap) => <span><span className="app-mono">{r.sku}</span> {r.name}</span> },
          { key: 'lot', label: 'Lot', mono: true, render: (r: Gap) => r.lot ?? '—' },
          { key: 'qty', label: 'Non parti', align: 'right' as const, mono: true, render: (r: Gap) => qty(r.qty) },
          { key: 'reason', label: 'Cause' },
          { key: 'confirmed_at', label: 'Depuis le', mono: true, render: (r: Gap) => date(r.confirmed_at) },
        ]} />
    </div>
  );
}

// ------------------------------------------------------------------ Fichiers échangés
type MsgStatus = 'received' | 'processed' | 'discrepancy' | 'error' | 'queued' | 'sent';
const MSG: Record<MsgStatus, { label: string; tone: Tone }> = {
  queued: { label: 'À transmettre', tone: 'warning' },
  sent: { label: 'Transmis', tone: 'positive' },
  received: { label: 'Reçu', tone: 'neutral' },
  processed: { label: 'Traité', tone: 'positive' },
  discrepancy: { label: 'Traité avec écart', tone: 'warning' },
  error: { label: 'En erreur', tone: 'negative' },
};
const KIND: Record<string, string> = {
  prep_order: 'Ordre de préparation', prep_report: 'Compte rendu de préparation', tracking: 'Suivi transporteur', stock: 'État de stock', unknown: 'Non reconnu',
};
interface MsgRow { id: string; location: string; direction: 'in' | 'out'; kind: string; file_name: string; external_ref: string | null; status: MsgStatus; detail: string | null; created_at: string; items_in_error: number }

function Messages() {
  const [rows, setRows] = React.useState<MsgRow[] | null>(null);
  const [filter, setFilter] = React.useState('todo');
  React.useEffect(() => { api<MsgRow[]>('/logistics/messages?limit=300').then(setRows); }, []);
  const todo = (r: MsgRow) => r.status === 'error' || r.status === 'queued' || r.status === 'discrepancy';
  const shown = (rows ?? []).filter((r) => (filter === 'todo' ? todo(r) : filter === 'all' ? true : r.direction === filter));
  return (
    <Table density="compact" rowKey="id" rows={shown} loading={!rows}
      toolbar={<div className="app-toolbar">
        <Select aria-label="Filtrer" value={filter} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFilter(e.target.value)} options={[
          { value: 'todo', label: `À regarder (${(rows ?? []).filter(todo).length})` },
          { value: 'in', label: 'Reçus du dépôt' }, { value: 'out', label: 'Envoyés au dépôt' }, { value: 'all', label: 'Tous' }]} />
      </div>}
      empty={<EmptyState icon="circle-check" title={filter === 'todo' ? 'Rien à regarder' : 'Aucun fichier'}
        description={filter === 'todo' ? 'Tous les fichiers échangés avec les dépôts ont été traités sans écart.' : 'Les fichiers apparaissent dès qu’un dépôt a un connecteur.'} />}
      columns={[
        { key: 'created_at', label: 'Le', mono: true, render: (r: MsgRow) => dateTime(r.created_at) },
        { key: 'location', label: 'Dépôt', mono: true },
        { key: 'direction', label: 'Sens', render: (r: MsgRow) => (r.direction === 'out' ? 'Envoyé' : 'Reçu') },
        { key: 'file_name', label: 'Fichier', primary: true, render: (r: MsgRow) => <a className="app-rowlink app-mono" href={`#/stock/fichiers/${r.id}`}>{r.file_name}</a> },
        { key: 'kind', label: 'Contenu', render: (r: MsgRow) => KIND[r.kind] ?? r.kind },
        { key: 'status', label: 'État', render: (r: MsgRow) => <Badge tone={MSG[r.status].tone}>{MSG[r.status].label}{r.items_in_error > 1 ? ` (${r.items_in_error})` : ''}</Badge> },
      ]} />
  );
}

interface MsgItem { key: string; line_nos: number[]; status: MsgStatus; detail: string | null; attempts: number; updated_at: string }
interface MsgDetail { id: string; location: string; direction: 'in' | 'out'; kind: string; file_name: string; external_ref: string | null; status: MsgStatus; detail: string | null; created_at: string; processed_at: string | null; items: MsgItem[] }

function MessagePage({ me, id }: { me: Me; id: string }) {
  const [m, setM] = React.useState<MsgDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [dismiss, setDismiss] = React.useState<MsgItem | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { api<MsgDetail>(`/logistics/messages/${id}`).then(setM).catch((e) => setError(e.message)); }, [id]);
  const canEdit = me.permissions.stock === 'edit';
  if (error && !m) return <div className="app-page"><Alert tone="negative">{error}</Alert></div>;
  if (!m) return <div className="app-page" />;
  const errors = m.items.filter((i) => i.status === 'error');
  async function retry() {
    setBusy(true); setError(null);
    try { setM(await api<MsgDetail>(`/logistics/messages/${id}/retry`, { method: 'POST' })); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function download() {
    // Le téléchargement d'un fichier aller en attente le marque « transmis » : on relit la fiche après.
    const a = document.createElement('a');
    a.href = `/logistics/messages/${id}/file`;
    a.download = m!.file_name;
    a.click();
    setTimeout(() => api<MsgDetail>(`/logistics/messages/${id}`).then(setM), 800);
  }
  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('stock/fichiers')}>Échanges dépôts</Button></div>
      <PageHeader title={<span className="app-mono">{m.file_name}</span>}
        description={`${m.direction === 'out' ? 'Envoyé à' : 'Reçu de'} ${m.location} · ${KIND[m.kind] ?? m.kind}`}
        actions={<div className="app-row">
          <Button icon="download" onClick={download}>{m.direction === 'out' && m.status === 'queued' ? 'Télécharger pour le dépôt' : 'Télécharger'}</Button>
          {canEdit && m.direction === 'in' && errors.length > 0 && <Button variant="primary" onClick={retry} disabled={busy}>Rejouer les erreurs</Button>}
        </div>} />
      {error && <Alert tone="negative">{error}</Alert>}
      {m.direction === 'out' && m.status === 'queued' && (
        <Alert tone="warning" title="Ce fichier n'est pas encore chez le dépôt">Téléchargez-le et transmettez-le au logisticien. Il passera en « transmis ».</Alert>
      )}
      {m.detail && <Alert tone={m.status === 'error' ? 'negative' : 'info'}>{m.detail}</Alert>}
      <DataList items={[
        { label: 'État', value: <Badge tone={MSG[m.status].tone}>{MSG[m.status].label}</Badge> },
        { label: m.direction === 'out' ? 'Créé le' : 'Reçu le', value: dateTime(m.created_at), mono: true },
        { label: 'Traité le', value: dateTime(m.processed_at), mono: true },
        ...(m.external_ref ? [{ label: 'Bon de livraison', value: m.external_ref, mono: true }] : []),
      ]} />
      {m.direction === 'in' && (
        <section className="app-section">
          <div className="app-sectionhead"><h2>Contenu traité</h2>
            <span className="app-muted app-small">Chaque élément s'applique une seule fois. Un élément en erreur n'a rien changé : corrigez la cause, puis rejouez.</span></div>
          <Table density="compact" rowKey="key" rows={m.items}
            empty={<EmptyState icon="info" title="Rien de traité" description="Le fichier n'a pas pu être lu." />}
            columns={[
              { key: 'key', label: 'Élément', mono: true, render: (i: MsgItem) => (i.key.startsWith('BL-') ? <a className="app-rowlink" href={`#/ventes/bl/${i.key}`}>{i.key}</a> : i.key) },
              { key: 'line_nos', label: 'Lignes', mono: true, render: (i: MsgItem) => i.line_nos.join(', ') || '—' },
              { key: 'status', label: 'État', render: (i: MsgItem) => <Badge tone={MSG[i.status].tone}>{MSG[i.status].label}</Badge> },
              { key: 'detail', label: 'Détail', primary: true, render: (i: MsgItem) => <span>{i.detail ?? '—'}{i.attempts > 1 ? <span className="app-muted app-small"> · {i.attempts} essais</span> : null}</span> },
            ]}
            actions={canEdit ? (i: MsgItem) => (i.status === 'error' ? <Button size="sm" variant="ghost" onClick={() => setDismiss(i)}>Classer</Button> : null) : undefined} />
        </section>
      )}
      {dismiss && <DismissForm id={id} item={dismiss} onClose={() => setDismiss(null)} onDone={(d) => { setM(d); setDismiss(null); }} />}
    </div>
  );
}

function DismissForm({ id, item, onClose, onDone }: { id: string; item: MsgItem; onClose: () => void; onDone: (m: MsgDetail) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const note = String(new FormData(e.currentTarget).get('note') ?? '');
    try { onDone(await api<MsgDetail>(`/logistics/messages/${id}/items/${encodeURIComponent(item.key)}/dismiss`, { json: { note } })); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={`Classer sans suite · ${item.key}`}
      description="L'élément ne sera plus rejoué et rien ne bouge dans l'ERP. Le motif et votre nom restent dans l'historique."
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="dismiss-form">Classer</Button></>}>
      <form id="dismiss-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Alert tone="info">{item.detail}</Alert>
        <Textarea name="note" label="Motif" required rows={3} placeholder="Le dépôt renvoie un fichier corrigé, confirmé à la main…" />
      </form>
    </Panel>
  );
}

// ------------------------------------------------------------------ Rapprochements
interface CountRow { number: string; location: string; as_of: string; created_at: string; file_name: string | null; lines: number; gaps: number; open_gaps: number }
function Counts() {
  const [rows, setRows] = React.useState<CountRow[] | null>(null);
  React.useEffect(() => { api<CountRow[]>('/stock/counts').then(setRows); }, []);
  return (
    <div className="app-stack">
      <p className="app-muted">Chaque état de stock envoyé par un dépôt est comparé au stock de l'ERP, article par article et lot par lot.</p>
      <Table density="compact" rowKey="number" rows={rows ?? []} loading={!rows}
        empty={<EmptyState icon="layout-grid" title="Aucun rapprochement" description="Un rapprochement se crée à chaque état de stock reçu d'un dépôt." />}
        columns={[
          { key: 'number', label: 'N°', mono: true, render: (r: CountRow) => <a className="app-rowlink" href={`#/stock/rapprochements/${r.number}`}>{r.number}</a> },
          { key: 'location', label: 'Dépôt', mono: true },
          { key: 'as_of', label: 'Stock au', mono: true, render: (r: CountRow) => date(r.as_of) },
          { key: 'lines', label: 'Lignes', align: 'right' as const, mono: true },
          { key: 'gaps', label: 'Écarts', align: 'right' as const, mono: true },
          { key: 'open_gaps', label: 'État', render: (r: CountRow) => (r.gaps === 0 ? <Badge tone="positive">Identique</Badge>
            : r.open_gaps ? <Badge tone="warning">{r.open_gaps} à régler</Badge> : <Badge tone="positive">Réglé</Badge>) },
        ]} />
    </div>
  );
}

interface CountLine { id: string; sku: string | null; name: string | null; external_code: string | null; lot: string | null; qty_depot: number; qty_erp: number; gap: number; qty_pending: number; resolution: 'aligned' | 'kept' | null; note: string | null; resolved_at: string | null }
interface CountDetail { number: string; location: string; as_of: string; created_at: string; lines: CountLine[] }

function CountPage({ me, number }: { me: Me; number: string }) {
  const [c, setC] = React.useState<CountDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [onlyGaps, setOnlyGaps] = React.useState(true);
  const [resolve, setResolve] = React.useState<{ line: CountLine; action: 'align' | 'keep' } | null>(null);
  const load = React.useCallback(() => api<CountDetail>(`/stock/counts/${number}`).then(setC).catch((e) => setError(e.message)), [number]);
  React.useEffect(() => { load(); }, [load]);
  const canEdit = me.permissions.stock === 'edit';
  if (error && !c) return <div className="app-page"><Alert tone="negative">{error}</Alert></div>;
  if (!c) return <div className="app-page" />;
  const gaps = c.lines.filter((l) => l.gap !== 0);
  const open = gaps.filter((l) => !l.resolution);
  const shown = onlyGaps ? gaps : c.lines;
  const signed = (v: number) => (v > 0 ? `+${qty(v)}` : qty(v));
  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('stock/rapprochements')}>Rapprochements</Button></div>
      <PageHeader title={`Rapprochement ${c.number}`} description={`Stock du dépôt ${c.location} au ${date(c.as_of)}, comparé à l'ERP le ${dateTime(c.created_at)}.`} />
      <div className="app-stats">
        <Stat label="Lignes comparées" value={c.lines.length} />
        <Stat label="Écarts" value={gaps.length} />
        <Stat label="À régler" value={open.length} tone={open.length ? 'deep' : 'sunken'} />
      </div>
      {open.length > 0 && <Alert tone="info" title="Comment régler un écart">
        « Aligner sur le dépôt » corrige le stock de l'ERP par un mouvement d'inventaire tracé. « Garder l'ERP » ne bouge rien, avec un motif
        (le dépôt s'est trompé, un BL en cours explique l'écart…). La colonne « BL en cours » montre ce que le dépôt a peut-être déjà sorti.
      </Alert>}
      <Table density="compact" rowKey="id" rows={shown}
        toolbar={<div className="app-toolbar"><Select aria-label="Lignes" value={onlyGaps ? 'gaps' : 'all'}
          onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setOnlyGaps(e.target.value === 'gaps')}
          options={[{ value: 'gaps', label: `Écarts seulement (${gaps.length})` }, { value: 'all', label: `Toutes les lignes (${c.lines.length})` }]} /></div>}
        empty={<EmptyState icon="circle-check" title="Stock identique" description="Le dépôt et l'ERP disent la même chose sur toutes les lignes." />}
        columns={[
          { key: 'sku', label: 'Article', primary: true, render: (l: CountLine) => (l.sku
            ? <span><a className="app-rowlink app-mono" href={`#/catalogue/${l.sku}`}>{l.sku}</a> {l.name}</span>
            : <span><span className="app-mono">{l.external_code}</span> <Badge tone="warning">Code inconnu</Badge></span>) },
          { key: 'lot', label: 'Lot', mono: true, render: (l: CountLine) => l.lot ?? '—' },
          { key: 'qty_depot', label: 'Dépôt', align: 'right' as const, mono: true, render: (l: CountLine) => qty(l.qty_depot) },
          { key: 'qty_erp', label: 'ERP', align: 'right' as const, mono: true, render: (l: CountLine) => qty(l.qty_erp) },
          { key: 'gap', label: 'Écart', align: 'right' as const, mono: true, render: (l: CountLine) => <span className={l.gap ? 'app-warn' : 'app-muted'}>{l.gap ? signed(l.gap) : '0'}</span> },
          { key: 'qty_pending', label: 'BL en cours', align: 'right' as const, mono: true, render: (l: CountLine) => (l.qty_pending ? qty(l.qty_pending) : '—') },
          { key: 'resolution', label: 'Règlement', render: (l: CountLine) => (l.resolution === 'aligned' ? <Badge tone="positive">ERP aligné</Badge>
            : l.resolution === 'kept' ? <span><Badge>ERP gardé</Badge> <span className="app-muted app-small">{l.note}</span></span>
              : l.gap ? <Badge tone="warning">À régler</Badge> : '—') },
        ]}
        actions={canEdit ? (l: CountLine) => (l.gap && !l.resolution ? <div className="app-row">
          {l.sku && <Button size="sm" onClick={() => setResolve({ line: l, action: 'align' })}>Aligner</Button>}
          <Button size="sm" variant="ghost" onClick={() => setResolve({ line: l, action: 'keep' })}>Garder l'ERP</Button>
        </div> : null) : undefined} />
      {resolve && <ResolveForm number={c.number} {...resolve} onClose={() => setResolve(null)} onDone={() => { setResolve(null); load(); }} />}
    </div>
  );
}

function ResolveForm({ number, line, action, onClose, onDone }: { number: string; line: CountLine; action: 'align' | 'keep'; onClose: () => void; onDone: () => void }) {
  const [error, setError] = React.useState<string | null>(null);
  const label = `${line.sku ?? line.external_code}${line.lot ? ` lot ${line.lot}` : ''}`;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const note = String(new FormData(e.currentTarget).get('note') ?? '').trim();
    try { await api(`/stock/counts/${number}/lines/${line.id}/resolve`, { json: { action, note: note || undefined } }); onDone(); }
    catch (err) { setError((err as Error).message); }
  }
  const align = action === 'align';
  return (
    <Panel title={align ? `Aligner sur le dépôt · ${label}` : `Garder le stock de l'ERP · ${label}`}
      description={align
        ? `Le stock de l'ERP passe de ${qty(line.qty_erp)} à ${qty(line.qty_depot)} (${line.gap > 0 ? '+' : ''}${qty(line.gap)}), par un mouvement d'inventaire qui cite ${number}.`
        : `L'ERP reste à ${qty(line.qty_erp)}, le dépôt dit ${qty(line.qty_depot)}. Rien ne bouge ; le motif reste dans l'historique.`}
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="resolve-form">{align ? 'Aligner' : 'Garder l’ERP'}</Button></>}>
      <form id="resolve-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        {line.qty_pending > 0 && <Alert tone="warning">{qty(line.qty_pending)} sont sur un BL envoyé au dépôt et pas encore confirmé : le dépôt les a peut-être déjà sortis. Dans ce cas, gardez l'ERP et attendez le compte rendu.</Alert>}
        <Textarea name="note" label={align ? 'Motif (facultatif)' : 'Motif'} required={!align} rows={3}
          placeholder={align ? 'Casse confirmée par le dépôt, inventaire tournant…' : 'Erreur de comptage du dépôt, BL en cours…'} />
      </form>
    </Panel>
  );
}

// ------------------------------------------------------------------ Dépôts et connecteurs
interface ConnectorRow { location: string; location_name: string; adapter: string; transport: 'manual' | 'folder' | 'sftp'; settings: Record<string, string | number>;
  secret_ref: string | null; every_minutes: number; active: boolean; lot_policy: 'erp' | 'depot'; last_run_at: string | null; last_error: string | null; files_in_error: number; files_waiting: number }
interface Loc { code: string; name: string; kind: string }
interface Adapter { id: string; label: string; notes: string }
const TRANSPORT: Record<string, string> = { manual: 'Manuel (fichiers déposés à l’écran)', folder: 'Dossier partagé', sftp: 'Serveur SFTP du logisticien' };

function Connectors({ me }: { me: Me }) {
  const [rows, setRows] = React.useState<ConnectorRow[] | null>(null);
  const [locations, setLocations] = React.useState<Loc[]>([]);
  React.useEffect(() => {
    api<ConnectorRow[]>('/logistics/connectors').then(setRows);
    api<Loc[]>('/locations').then((l) => setLocations(l.filter((x) => x.kind === 'warehouse')));
  }, []);
  const byCode = new Map((rows ?? []).map((r) => [r.location, r]));
  const all = locations.map((l) => ({ code: l.code, name: l.name, c: byCode.get(l.code) }));
  const canSet = me.permissions.settings === 'edit';
  return (
    <Table density="compact" rowKey="code" rows={all} loading={!rows}
      empty={<EmptyState icon="layout-grid" title="Aucun entrepôt" description="Créez un emplacement de type entrepôt pour le relier à un logisticien." />}
      columns={[
        { key: 'code', label: 'Dépôt', mono: true, render: (r: { code: string }) => <a className="app-rowlink" href={`#/stock/depots/${r.code}`}>{r.code}</a> },
        { key: 'name', label: 'Nom', primary: true },
        { key: 'transport', label: 'Échanges', render: (r: { c?: ConnectorRow }) => (r.c ? `${TRANSPORT[r.c.transport]}${r.c.active ? '' : ' · en pause'}` : <span className="app-muted">Pas de logisticien branché</span>) },
        { key: 'last', label: 'Dernier passage', mono: true, render: (r: { c?: ConnectorRow }) => (r.c?.transport === 'manual' ? '—' : dateTime(r.c?.last_run_at)) },
        { key: 'state', label: 'État', render: (r: { c?: ConnectorRow }) => (!r.c ? '—'
          : r.c.last_error || r.c.files_in_error ? <Badge tone="negative">{r.c.files_in_error ? `${r.c.files_in_error} fichier(s) en erreur` : 'Erreur au dernier passage'}</Badge>
            : r.c.files_waiting ? <Badge tone="warning">{r.c.files_waiting} à transmettre</Badge> : <Badge tone="positive">À jour</Badge>) },
      ]}
      actions={(r: { code: string; c?: ConnectorRow }) => (!r.c && canSet ? <Button size="sm" onClick={() => go(`stock/depots/${r.code}`)}>Brancher</Button> : null)} />
  );
}

function ConnectorPage({ me, code }: { me: Me; code: string }) {
  const [c, setC] = React.useState<ConnectorRow | null | undefined>(undefined);
  const [adapters, setAdapters] = React.useState<Adapter[]>([]);
  const [edit, setEdit] = React.useState(false);
  const [codes, setCodes] = React.useState(false);
  const [run, setRun] = React.useState<{ sent: string[]; received: { file: string; status: MsgStatus }[]; errors: string[] } | null>(null);
  const [upload, setUpload] = React.useState<{ file: string; status: MsgStatus; id: string } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const load = React.useCallback(() => api<ConnectorRow[]>('/logistics/connectors').then((r) => setC(r.find((x) => x.location === code) ?? null)), [code]);
  React.useEffect(() => { load(); api<Adapter[]>('/logistics/adapters').then(setAdapters); }, [load]);
  const canSet = me.permissions.settings === 'edit';
  const canEdit = me.permissions.stock === 'edit';
  if (c === undefined) return <div className="app-page" />;

  async function runNow() {
    setBusy(true); setError(null); setRun(null);
    try { setRun(await api(`/logistics/connectors/${code}/run`, { method: 'POST' })); load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function onFiles(files: File[]) {
    setError(null); setUpload(null);
    for (const f of files) {
      try {
        const r = await api<{ id: string; status: MsgStatus }>(`/logistics/connectors/${code}/files`, { json: { fileName: f.name, content: decode(await f.arrayBuffer()) } });
        setUpload({ file: f.name, status: r.status, id: r.id });
      } catch (e) { setError(`${f.name} : ${(e as Error).message}`); }
    }
    load();
  }
  const adapter = adapters.find((a) => a.id === c?.adapter);
  return (
    <div className="app-page app-narrow">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('stock/depots')}>Dépôts</Button></div>
      <PageHeader title={`Dépôt ${code}`} description={c ? `${adapter?.label ?? c.adapter} · ${TRANSPORT[c.transport]}` : 'Aucun logisticien branché sur ce dépôt.'}
        actions={<div className="app-row">
          {c && canSet && <Button icon="pencil" onClick={() => setEdit(true)}>Réglages</Button>}
          {!c && canSet && <Button variant="primary" onClick={() => setEdit(true)}>Brancher un logisticien</Button>}
          {c && c.transport !== 'manual' && canEdit && <Button variant="primary" onClick={runNow} disabled={busy}>Lancer un passage</Button>}
        </div>} />
      {error && <Alert tone="negative">{error}</Alert>}
      {c?.last_error && <Alert tone="negative" title="Erreur au dernier passage">{c.last_error}</Alert>}
      {adapter && <Alert tone="info">{adapter.notes}</Alert>}
      {run && <Alert tone={run.errors.length ? 'warning' : 'positive'} title="Passage terminé">
        {run.sent.length} fichier(s) envoyé(s), {run.received.length} reçu(s).{run.errors.length ? ` ${run.errors.join(' · ')}` : ''}
      </Alert>}
      {c && <DataList items={[
        { label: 'Traducteur', value: adapter?.label ?? c.adapter },
        { label: 'Échanges', value: `${TRANSPORT[c.transport]}${c.active ? '' : ' (en pause)'}` },
        { label: 'Lot', value: c.lot_policy === 'depot' ? 'choisi par le dépôt' : 'imposé par l’ERP' },
        ...(c.transport !== 'manual' ? [
          { label: 'Fréquence', value: `toutes les ${c.every_minutes} min` },
          { label: 'Dernier passage', value: dateTime(c.last_run_at), mono: true },
          ...(c.secret_ref ? [{ label: 'Mot de passe', value: `variable ${c.secret_ref}`, mono: true }] : []),
        ] : []),
        { label: 'Fichiers', value: <a className="app-rowlink" href="#/stock/fichiers">{c.files_in_error} en erreur, {c.files_waiting} à transmettre</a> },
      ]} />}
      {c && canEdit && (
        <section className="app-section">
          <div className="app-sectionhead"><h2>Déposer un fichier du dépôt</h2>
            <span className="app-muted app-small">Compte rendu, suivi ou état de stock reçu par mail ou téléchargé. Même traitement qu'un fichier lu automatiquement.</span></div>
          <FileUpload accept=".csv,.txt" multiple onFiles={onFiles} title="Glissez le fichier ici" description="ou cliquez pour le choisir" />
          {upload && <Alert tone={MSG[upload.status].tone === 'negative' ? 'negative' : MSG[upload.status].tone === 'warning' ? 'warning' : 'positive'}
            action={<Button size="sm" onClick={() => go(`stock/fichiers/${upload.id}`)}>Voir le détail</Button>}>
            {upload.file} : {MSG[upload.status].label.toLowerCase()}.
          </Alert>}
        </section>
      )}
      {c && (
        <section className="app-section">
          <div className="app-sectionhead"><h2>Codes articles chez le logisticien</h2>
            <Button size="sm" onClick={() => setCodes(true)}>{canEdit || canSet ? 'Voir et modifier' : 'Voir'}</Button></div>
          <p className="app-muted app-small">Sans correspondance, le dépôt reçoit notre code. En retour, on reconnaît sa correspondance, notre code ou l'EAN.</p>
        </section>
      )}
      {edit && <ConnectorForm code={code} existing={c ?? undefined} adapters={adapters} onClose={() => setEdit(false)} onDone={() => { setEdit(false); load(); }} />}
      {codes && <CodesPanel code={code} canEdit={canEdit || canSet} onClose={() => setCodes(false)} />}
    </div>
  );
}

function ConnectorForm({ code, existing, adapters, onClose, onDone }: { code: string; existing?: ConnectorRow; adapters: Adapter[]; onClose: () => void; onDone: () => void }) {
  const s = existing?.settings ?? {};
  const [transport, setTransport] = React.useState<string>(existing?.transport ?? 'manual');
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const settings: Record<string, string | number> = {};
    for (const k of ['outDir', 'inDir', 'archiveDir', 'host', 'user']) if (f[k]?.trim()) settings[k] = f[k].trim();
    if (f.port?.trim()) settings.port = Number(f.port);
    try {
      await api(`/logistics/connectors/${code}`, { method: 'PUT', json: {
        adapter: f.adapter, transport, settings, secretRef: f.secretRef?.trim() || null,
        everyMinutes: Number(f.everyMinutes) || 60, active: f.active !== 'off', lotPolicy: f.lotPolicy } });
      onDone();
    } catch (err) { setError((err as Error).message); }
  }
  const auto = transport !== 'manual';
  return (
    <Panel title={existing ? `Réglages du dépôt ${code}` : `Brancher un logisticien sur ${code}`}
      description="Le traducteur lit et écrit le format de fichiers du logisticien. Le transport dit comment les fichiers circulent."
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="connector-form">Enregistrer</Button></>}>
      <form id="connector-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Select name="adapter" label="Traducteur (format du logisticien)" defaultValue={existing?.adapter ?? adapters[0]?.id}
          options={adapters.map((a) => ({ value: a.id, label: a.label }))} />
        <Select name="lotPolicy" label="Qui choisit le lot ?" defaultValue={existing?.lot_policy ?? 'erp'}
          hint="Le Roy choisit lui-même ses lots : le stock sort alors des lots qu'il a réellement servis."
          options={[{ value: 'depot', label: 'Le dépôt (il nous dit quels lots sont partis)' }, { value: 'erp', label: "L'ERP (le dépôt doit servir le lot demandé)" }]} />
        <Select label="Échanges" value={transport} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setTransport(e.target.value)}
          options={Object.entries(TRANSPORT).map(([value, label]) => ({ value, label }))} />
        {transport === 'sftp' && <>
          <Alert tone="warning">Le transport SFTP n'est pas encore branché : il faut l'adresse et un accès de test du logisticien.</Alert>
          <Input name="host" label="Adresse du serveur" defaultValue={String(s.host ?? '')} />
          <div className="app-formgrid--3 app-formgrid">
            <Input name="port" label="Port" inputMode="numeric" defaultValue={String(s.port ?? '22')} />
            <Input name="user" label="Utilisateur" defaultValue={String(s.user ?? '')} />
            <Input name="secretRef" label="Variable du mot de passe" defaultValue={existing?.secret_ref ?? ''} placeholder="SFTP_LEROY_PASSWORD"
              hint="Le mot de passe se range chez l'hébergeur, jamais ici." />
          </div>
        </>}
        {auto && <>
          <Input name="outDir" label="Dossier aller (ordres de préparation)" defaultValue={String(s.outDir ?? '')} required />
          <Input name="inDir" label="Dossier retour (comptes rendus, suivi, stock)" defaultValue={String(s.inDir ?? '')} required />
          {transport === 'folder' && <Input name="archiveDir" label="Dossier d'archive" defaultValue={String(s.archiveDir ?? '')} required />}
          <Input name="everyMinutes" label="Fréquence (minutes)" inputMode="numeric" defaultValue={String(existing?.every_minutes ?? 60)} hint="10 minutes au moins." />
        </>}
        {existing && <Select name="active" label="État" defaultValue={existing.active ? 'on' : 'off'}
          options={[{ value: 'on', label: 'Actif' }, { value: 'off', label: 'En pause (aucun passage automatique)' }]} />}
      </form>
    </Panel>
  );
}

interface CodeRow { sku: string; name: string; external_code: string }
function CodesPanel({ code, canEdit, onClose }: { code: string; canEdit: boolean; onClose: () => void }) {
  const [rows, setRows] = React.useState<CodeRow[] | null>(null);
  const [sku, setSku] = React.useState('');
  const [ext, setExt] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const load = React.useCallback(() => api<CodeRow[]>(`/logistics/connectors/${code}/item-codes`).then(setRows), [code]);
  React.useEffect(() => { load(); }, [load]);
  async function save(list: { sku: string; code: string }[]) {
    setError(null);
    try { await api(`/logistics/connectors/${code}/item-codes`, { method: 'PUT', json: { codes: list } }); setSku(''); setExt(''); load(); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <Panel size="lg" title={`Codes articles chez le logisticien · ${code}`}
      description="Seulement les articles dont le code diffère du nôtre chez ce dépôt." onClose={onClose}>
      <div className="app-stack">
        {error && <Alert tone="negative">{error}</Alert>}
        {canEdit && <form className="app-row app-nowrap" onSubmit={(e) => { e.preventDefault(); if (sku.trim() && ext.trim()) save([{ sku: sku.trim().toUpperCase(), code: ext.trim() }]); }}>
          <Input label="Notre code" value={sku} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSku(e.target.value)} />
          <Input label="Code chez le logisticien" value={ext} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setExt(e.target.value)} />
          <Button type="submit" variant="primary">Ajouter</Button>
        </form>}
        <Table density="compact" rowKey="sku" rows={rows ?? []} loading={!rows}
          empty={<EmptyState icon="package" title="Aucune correspondance" description="Le dépôt reçoit nos propres codes articles." />}
          columns={[
            { key: 'sku', label: 'Notre code', mono: true },
            { key: 'name', label: 'Désignation', primary: true },
            { key: 'external_code', label: 'Chez le logisticien', mono: true },
          ]}
          actions={canEdit ? (r: CodeRow) => <Button size="sm" variant="ghost" onClick={() => save([{ sku: r.sku, code: '' }])}>Retirer</Button> : undefined} />
      </div>
    </Panel>
  );
}
