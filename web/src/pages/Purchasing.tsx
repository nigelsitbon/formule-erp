import React from 'react';
import { Alert, Badge, Button, Checkbox, DataList, EmptyState, Input, PageHeader, Select, Table, Tabs, Textarea } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { ArticlePicker } from '../components/ArticlePicker';
import { api, euro, qty } from '../api';
import { go, type Me } from '../App';
import { Footer, Seller, Toolbar, useCompany } from './SalesPrint';

// Achats : commande fournisseur → envoyée → réceptions par lot (à l'entrepôt ou chez le façonnier) → reçue ou soldée.

type Status = 'draft' | 'sent' | 'partial' | 'received' | 'closed' | 'cancelled';
const STATUS: Record<Status, { label: string; tone: 'neutral' | 'accent' | 'warning' | 'positive' | 'negative' }> = {
  draft: { label: 'Brouillon', tone: 'neutral' },
  sent: { label: 'Envoyée', tone: 'accent' },
  partial: { label: 'Reçue en partie', tone: 'warning' },
  received: { label: 'Reçue', tone: 'positive' },
  closed: { label: 'Soldée', tone: 'positive' },
  cancelled: { label: 'Annulée', tone: 'negative' },
};
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString('fr-FR') : '—');
const today = () => new Date().toISOString().slice(0, 10);
const n = (v: string) => Number(v.replace(',', '.')) || 0;

export function Purchasing({ me, route }: { me: Me; route: string[] }) {
  if (route[1] === 'nouvelle') return <PoForm />;
  if (route[1] && route[2] === 'imprimer') return <PoPrint number={route[1]} />;
  if (route[1]) return <PoPage me={me} number={route[1]} />;
  return <PoList me={me} />;
}

// ------------------------------------------------------------------ Liste
interface PoRow { number: string; status: Status; ordered_on: string; expected_on: string | null; vendor_name: string; location: string; total: string; qty: string; qty_received: string; late: boolean }

function PoList({ me }: { me: Me }) {
  const [rows, setRows] = React.useState<PoRow[] | null>(null);
  const [tab, setTab] = React.useState('open');
  React.useEffect(() => { api<PoRow[]>('/purchase-orders').then(setRows); }, []);
  const groups: Record<string, Status[]> = { draft: ['draft'], open: ['sent', 'partial'], done: ['received', 'closed', 'cancelled'] };
  const filter = (s: Status[]) => (rows ?? []).filter((r) => s.includes(r.status));
  const late = filter(groups.open!).filter((r) => r.late).length;
  const canEdit = me.permissions.purchasing === 'edit';
  return (
    <div className="app-page">
      <PageHeader title="Achats" description="Commandes fournisseurs et réceptions, à l'entrepôt ou chez vos façonniers."
        actions={canEdit ? <Button variant="primary" icon="plus" onClick={() => go('achats/nouvelle')}>Nouvelle commande</Button> : undefined} />
      <Tabs label="Achats" value={tab} onChange={setTab} items={[
        { id: 'open', label: `À recevoir (${filter(groups.open!).length}${late ? `, ${late} en retard` : ''})` },
        { id: 'draft', label: `Brouillons (${filter(groups.draft!).length})` },
        { id: 'done', label: 'Reçues et soldées' },
      ]} />
      <Table density="compact" rowKey="number" rows={filter(groups[tab]!)} loading={!rows}
        empty={<EmptyState icon="download" title="Aucune commande" description="Une commande fournisseur se prépare en brouillon, part chez le fournisseur, puis se réceptionne au fil des livraisons."
          action={canEdit ? <Button variant="primary" icon="plus" onClick={() => go('achats/nouvelle')}>Nouvelle commande</Button> : undefined} />}
        columns={[
          { key: 'number', label: 'N°', mono: true, render: (r: PoRow) => <a className="app-rowlink" href={`#/achats/${r.number}`}>{r.number}</a> },
          { key: 'vendor_name', label: 'Fournisseur', primary: true },
          { key: 'ordered_on', label: 'Date', mono: true, render: (r: PoRow) => date(r.ordered_on) },
          { key: 'expected_on', label: 'Attendue', mono: true, render: (r: PoRow) => <span className={r.late ? 'app-warn' : undefined}>{date(r.expected_on)}</span> },
          { key: 'location', label: 'Livrer à', mono: true },
          { key: 'status', label: 'Statut', render: (r: PoRow) => <Badge tone={r.late ? 'negative' : STATUS[r.status].tone}>{r.late ? 'En retard' : STATUS[r.status].label}</Badge> },
          { key: 'received', label: 'Reçu', align: 'right' as const, mono: true, render: (r: PoRow) => `${qty(r.qty_received)} / ${qty(r.qty)}` },
          { key: 'total', label: 'Total HT', align: 'right' as const, mono: true, render: (r: PoRow) => euro(r.total) },
        ]} />
    </div>
  );
}

// ------------------------------------------------------------------ Saisie
interface Vendor { code: string; name: string; blocked: boolean }
interface Loc { code: string; name: string; kind: string }
interface CatItem { sku: string; name: string; kind: string; unit: string; vendor_ref: string | null; unit_price: string | null; moq: string | null;
  breaks: { min_qty: number; unit_price: number }[] | null; on_hand: string; on_order: string }
interface Draft { sku: string; qty: string; price: string }
const emptyLine = (): Draft => ({ sku: '', qty: '', price: '' });
const tariff = (c: CatItem | undefined, q: number) => {
  if (!c?.unit_price) return null;
  const b = (c.breaks ?? []).filter((x) => x.min_qty <= q).sort((a, z) => z.min_qty - a.min_qty)[0];
  return b ? Number(b.unit_price) : Number(c.unit_price);
};

function PoForm({ existing }: { existing?: PoDetail }) {
  const [vendors, setVendors] = React.useState<Vendor[]>([]);
  const [locations, setLocations] = React.useState<Loc[]>([]);
  const [vendor, setVendor] = React.useState(existing?.vendor ?? '');
  const [location, setLocation] = React.useState(existing?.location ?? '');
  const [expected, setExpected] = React.useState(existing?.expected_on?.slice(0, 10) ?? '');
  const [notes, setNotes] = React.useState(existing?.notes ?? '');
  const [catalogue, setCatalogue] = React.useState<CatItem[]>([]);
  const [lines, setLines] = React.useState<Draft[]>(existing
    ? [...existing.lines.map((l) => ({ sku: l.sku, qty: String(Number(l.qty)), price: String(Number(l.unit_price)) })), emptyLine()] : [emptyLine()]);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const refs = React.useRef<(HTMLInputElement | null)[]>([]);

  React.useEffect(() => {
    api<Vendor[]>('/vendors').then(setVendors);
    api<Loc[]>('/locations').then((l) => { setLocations(l); if (!location) setLocation(l.find((x) => x.kind === 'warehouse')?.code ?? ''); });
  }, []);
  React.useEffect(() => { if (vendor) api<CatItem[]>(`/purchasing/catalogue?vendor=${encodeURIComponent(vendor)}`).then(setCatalogue); }, [vendor]);
  const bySku = new Map(catalogue.map((c) => [c.sku, c]));
  const search = catalogue.length ? async (q: string) => {
    const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const words = fold(q).split(/\s+/).filter(Boolean);
    return catalogue.filter((c) => words.every((w) => fold(`${c.sku} ${c.name} ${c.vendor_ref ?? ''}`).includes(w))).slice(0, 12)
      .map((c) => ({ sku: c.sku, name: c.name, kind: c.kind,
        extra: <span className="app-mono app-muted app-small">{c.vendor_ref ?? ''} · {qty(c.on_hand)} en stock · {c.unit_price ? euro(c.unit_price, 3) : 'sans tarif'}</span> }));
  } : undefined;

  const computed = lines.map((l) => {
    const item = bySku.get(l.sku.trim());
    const q = n(l.qty);
    const listed = tariff(item, q);
    const unit = l.price ? n(l.price) : listed;
    return { ...l, item, q, listed, unit, amount: unit === null ? 0 : Math.round(q * unit * 100) / 100 };
  });
  const filled = computed.filter((l) => l.sku.trim());
  const total = filled.reduce((s, l) => s + l.amount, 0);
  function update(i: number, patch: Partial<Draft>) {
    const next = lines.map((l, j) => (j === i ? { ...l, ...patch } : l));
    if (i === next.length - 1 && (next[i]!.sku || next[i]!.qty)) next.push(emptyLine());
    setLines(next);
  }

  async function save(send: boolean) {
    setError(null);
    if (!vendor) { setError('Choisissez un fournisseur.'); return; }
    if (!filled.length) { setError('Ajoutez au moins une ligne.'); return; }
    const bad = filled.find((l) => l.q <= 0 || l.unit === null);
    if (bad) { setError(bad.q <= 0 ? `Quantité manquante pour ${bad.sku}` : `${bad.sku} n'a pas de tarif chez ce fournisseur : indiquez le prix.`); return; }
    setBusy(true);
    try {
      const body = { vendor, location, expectedOn: expected || undefined, notes: notes || undefined,
        lines: filled.map((l) => ({ sku: l.sku.trim(), qty: l.q, unitPrice: l.unit !== l.listed ? l.unit : undefined })) };
      const o = existing ? await api<PoDetail>(`/purchase-orders/${existing.number}`, { method: 'PUT', json: body })
        : await api<PoDetail>('/purchase-orders', { json: body });
      if (send) await api(`/purchase-orders/${o.number}/send`, { method: 'POST' });
      if (existing) window.dispatchEvent(new HashChangeEvent('hashchange'));
      go(`achats/${o.number}`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go(existing ? `achats/${existing.number}` : 'achats')}>{existing?.number ?? 'Achats'}</Button></div>
      <PageHeader title={existing ? `Modifier ${existing.number}` : 'Nouvelle commande fournisseur'}
        description="Le prix vient du tarif du fournisseur, palier de quantité compris. Vous pouvez le remplacer ligne à ligne." />
      {error && <Alert tone="negative">{error}</Alert>}
      <div className="app-formgrid">
        <Select label="Fournisseur" value={vendor} placeholder="Choisir un fournisseur" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setVendor(e.target.value)}
          options={vendors.map((v) => ({ value: v.code, label: `${v.name} (${v.code})`, disabled: v.blocked }))} />
        <Select label="Livrer à" value={location} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setLocation(e.target.value)}
          hint={locations.find((l) => l.code === location)?.kind === 'subcontractor' ? 'Livraison directe chez le façonnier : le stock y sera suivi.' : undefined}
          options={locations.filter((l) => ['warehouse', 'subcontractor'].includes(l.kind)).map((l) => ({ value: l.code, label: `${l.name} (${l.code})` }))} />
        <Input type="date" label="Livraison attendue le" value={expected} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setExpected(e.target.value)} />
      </div>
      <div className="app-entry app-entry--po" role="table" aria-label="Lignes de commande fournisseur">
        <div className="app-entry__head" role="row">
          <span>Référence</span><span>Désignation</span><span className="is-right">En stock</span><span className="is-right">Quantité</span>
          <span className="is-right">Prix HT</span><span className="is-right">Montant HT</span><span />
        </div>
        {computed.map((l, i) => {
          const belowMoq = l.item?.moq && l.q > 0 && l.q < Number(l.item.moq);
          return (
            <div className="app-entry__row" role="row" key={i}>
              <ArticlePicker value={l.sku} ariaLabel={`Référence ligne ${i + 1}`} placeholder={i === computed.length - 1 ? 'Ajouter…' : ''}
                inputRef={(el) => { refs.current[i * 2] = el; }} search={search} kinds={search ? undefined : ['raw_material', 'packaging', 'bulk', 'marketing', 'finished']}
                onChange={(v) => update(i, { sku: v.toUpperCase() })}
                onPick={(h) => { update(i, { sku: h.sku }); setTimeout(() => refs.current[i * 2 + 1]?.focus()); }}
                onEnter={() => refs.current[i * 2 + 1]?.focus()} />
              <span className="app-ellipsis">{l.item ? `${l.item.name}${l.item.vendor_ref ? ` · ${l.item.vendor_ref}` : ''}` : l.sku ? <span className="app-muted">Hors tarif de ce fournisseur</span> : ''}</span>
              <span className="is-right app-mono app-muted">{l.item ? qty(l.item.on_hand) : ''}</span>
              <span className="app-stack app-stack--tight">
                <input className="app-cell is-right app-mono" inputMode="decimal" value={l.qty} aria-label={`Quantité ligne ${i + 1}`}
                  ref={(el) => { refs.current[i * 2 + 1] = el; }} onChange={(e) => update(i, { qty: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setTimeout(() => refs.current[(i + 1) * 2]?.focus()); } }} />
                {belowMoq && <span className="app-warn app-small is-right">minimum {qty(l.item!.moq)}</span>}
              </span>
              <input className="app-cell is-right app-mono" inputMode="decimal" value={l.price} aria-label={`Prix ligne ${i + 1}`}
                placeholder={l.listed !== null ? String(l.listed).replace('.', ',') : l.sku ? 'à saisir' : ''} onChange={(e) => update(i, { price: e.target.value })} />
              <span className="is-right app-mono">{l.sku && l.q && l.unit !== null ? euro(l.amount) : ''}</span>
              <span>{l.sku && <button type="button" className="app-iconbtn" aria-label={`Supprimer la ligne ${i + 1}`}
                onClick={() => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : [emptyLine()])}>×</button>}</span>
            </div>);
        })}
      </div>
      <div className="app-totals"><DataList items={[{ label: 'Total HT', value: euro(total), mono: true }]} /></div>
      <Input label="Note pour le fournisseur" value={notes} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNotes(e.target.value)} />
      <div className="app-actions">
        <Button disabled={busy} onClick={() => save(false)}>Enregistrer le brouillon</Button>
        <Button variant="primary" disabled={busy} onClick={() => save(true)}>Envoyer au fournisseur</Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Fiche commande
interface PoDetail {
  number: string; status: Status; ordered_on: string; expected_on: string | null; vendor_ref: string | null; notes: string | null; sent_at: string | null; closed_reason: string | null;
  vendor: string; vendor_name: string; vendor_email: string | null; vendor_address: string | null; location: string; location_name: string; location_kind: string; created_by: string | null; total: number;
  lines: { seq: number; sku: string; name: string; unit: string; lot_tracked: boolean; vendor_ref: string | null; qty: string; unit_price: string; qty_received: string; qty_cancelled: string; qty_open: string; amount: number }[];
  receipts: { number: string; received_on: string; delivery_note: string | null; location: string; received_by: string | null;
    lines: { sku: string; lot: string | null; expires_on: string | null; qty: number; qty_refused: number; refused_reason: string | null }[] }[];
}

function PoPage({ me, number }: { me: Me; number: string }) {
  const [o, setO] = React.useState<PoDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);
  const [panel, setPanel] = React.useState<'receive' | 'close' | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { api<PoDetail>(`/purchase-orders/${number}`).then(setO).catch((e) => setError(e.message)); setEditing(false); }, [number]);
  if (!o) return <div className="app-page">{error ? <Alert tone="negative">{error}</Alert> : <PageHeader title={number} description="Chargement…" />}</div>;
  if (editing) return <PoForm existing={o} />;
  const canEdit = me.permissions.purchasing === 'edit';
  const canReceive = canEdit || me.permissions.stock === 'edit';
  const open = ['sent', 'partial'].includes(o.status);
  async function send() {
    setBusy(true); setError(null);
    try { setO(await api<PoDetail>(`/purchase-orders/${number}/send`, { method: 'POST' })); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const refused = o.receipts.flatMap((r) => r.lines.filter((l) => l.qty_refused > 0).map((l) => ({ ...l, receipt: r.number })));

  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('achats')}>Achats</Button></div>
      <PageHeader title={<span className="app-row">{o.number}<Badge tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Badge></span>}
        description={`${o.vendor_name} · livraison ${o.location_kind === 'subcontractor' ? 'chez le façonnier' : 'à'} ${o.location_name}`}
        actions={<div className="app-row">
          <Button variant="ghost" icon="file-text" onClick={() => go(`achats/${o.number}/imprimer`)}>Bon de commande</Button>
          {o.status === 'draft' && canEdit && <><Button icon="pencil" onClick={() => setEditing(true)}>Modifier</Button>
            <Button variant="primary" disabled={busy} onClick={send}>Envoyer au fournisseur</Button></>}
          {open && canReceive && <Button variant="primary" icon="download" onClick={() => setPanel('receive')}>Réceptionner</Button>}
          {(o.status === 'draft' || open) && canEdit && <Button variant="ghost" onClick={() => setPanel('close')}>{o.status === 'partial' ? 'Solder le reliquat' : 'Annuler'}</Button>}
        </div>} />
      {error && <Alert tone="negative">{error}</Alert>}
      {o.status === 'draft' && <Alert tone="info">Brouillon : imprimez ou enregistrez le bon de commande en PDF pour le fournisseur, puis cliquez sur « Envoyer au fournisseur ». La commande ne se modifie plus ensuite.</Alert>}
      <DataList items={[
        { label: 'Date', value: date(o.ordered_on) },
        { label: 'Livraison attendue', value: date(o.expected_on) },
        { label: 'Confirmation fournisseur', value: o.vendor_ref ?? '—' },
        ...(o.notes ? [{ label: 'Note', value: o.notes }] : []),
        ...(o.closed_reason ? [{ label: 'Soldée', value: o.closed_reason }] : []),
      ]} />
      <Table density="compact" rowKey="seq" rows={o.lines} columns={[
        { key: 'sku', label: 'Référence', mono: true },
        { key: 'name', label: 'Désignation', primary: true, render: (l: PoDetail['lines'][number]) => <span>{l.name}{l.vendor_ref ? <span className="app-muted"> · {l.vendor_ref}</span> : null}</span> },
        { key: 'qty', label: 'Commandé', align: 'right' as const, mono: true, render: (l: PoDetail['lines'][number]) => qty(l.qty) },
        { key: 'qty_received', label: 'Reçu', align: 'right' as const, mono: true, render: (l: PoDetail['lines'][number]) => qty(l.qty_received) },
        { key: 'qty_open', label: 'Reste', align: 'right' as const, mono: true, render: (l: PoDetail['lines'][number]) => (Number(l.qty_open) ? <span className="app-warn">{qty(l.qty_open)}</span> : '—') },
        { key: 'unit_price', label: 'Prix HT', align: 'right' as const, mono: true, render: (l: PoDetail['lines'][number]) => euro(l.unit_price, 3) },
        { key: 'amount', label: 'Montant HT', align: 'right' as const, mono: true, render: (l: PoDetail['lines'][number]) => euro(l.amount) },
      ]} />
      <div className="app-totals"><DataList items={[{ label: 'Total HT', value: euro(o.total), mono: true }]} /></div>

      {o.receipts.length > 0 && <section className="app-section">
        <h2 className="fm-text-heading">Réceptions</h2>
        <Table density="compact" rowKey={(r: { key: string }) => r.key}
          rows={o.receipts.flatMap((r) => r.lines.map((l, i) => ({ key: `${r.number}-${i}`, number: i ? '' : r.number, received_on: i ? '' : date(r.received_on),
            note: i ? '' : (r.delivery_note ?? ''), location: i ? '' : r.location, ...l })))}
          columns={[
            { key: 'number', label: 'Réception', mono: true },
            { key: 'received_on', label: 'Date', mono: true },
            { key: 'note', label: 'BL fournisseur', mono: true },
            { key: 'location', label: 'Où', mono: true },
            { key: 'sku', label: 'Référence', mono: true, primary: true },
            { key: 'lot', label: 'Lot', mono: true, render: (r: { lot: string | null; expires_on: string | null }) => (r.lot ? `${r.lot}${r.expires_on ? ` · ${date(r.expires_on)}` : ''}` : '—') },
            { key: 'qty', label: 'Accepté', align: 'right' as const, mono: true, render: (r: { qty: number }) => qty(r.qty) },
            { key: 'qty_refused', label: 'Refusé', align: 'right' as const, mono: true, render: (r: { qty_refused: number }) => (r.qty_refused ? <span className="app-warn">{qty(r.qty_refused)}</span> : '—') },
          ]} />
        {refused.length > 0 && <p className="app-warn app-small">Non conforme : {refused.map((r) => `${r.sku} ${qty(r.qty_refused)} (${r.refused_reason})`).join(' ; ')}. Ces quantités restent dues par le fournisseur.</p>}
      </section>}
      {panel === 'receive' && <ReceiveForm o={o} onClose={() => setPanel(null)} onDone={(r) => { setO(r); setPanel(null); }} />}
      {panel === 'close' && <CloseForm o={o} onClose={() => setPanel(null)} onDone={(r) => { setO(r); setPanel(null); }} />}
    </div>
  );
}

function ReceiveForm({ o, onClose, onDone }: { o: PoDetail; onClose: () => void; onDone: (o: PoDetail) => void }) {
  const lines = o.lines.filter((l) => Number(l.qty_open) > 0);
  const [rows, setRows] = React.useState(lines.map((l) => ({ qty: String(Number(l.qty_open)), lot: '', expires: '', refused: '', reason: '' })));
  const [over, setOver] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const r = await api<{ order: PoDetail }>(`/purchase-orders/${o.number}/receipts`, { json: {
        receivedOn: f.receivedOn || undefined, deliveryNote: f.deliveryNote || undefined, acceptOver: over || undefined,
        lines: lines.map((l, i) => ({ sku: l.sku, qty: n(rows[i]!.qty), lot: rows[i]!.lot || undefined, expiresOn: rows[i]!.expires || undefined,
          refused: n(rows[i]!.refused) || undefined, refusedReason: rows[i]!.reason || undefined })).filter((l) => l.qty > 0 || l.refused) } });
      onDone(r.order);
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={`Réceptionner ${o.number}`} description={`Ce qui est arrivé ${o.location_kind === 'subcontractor' ? 'chez le façonnier' : 'à l’entrepôt'}, lot par lot. Ce qui ne vient pas reste en attente sur la commande.`}
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="receive-form">Entrer en stock</Button></>}>
      <form id="receive-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <div className="app-formgrid app-formgrid--2">
          <Input name="deliveryNote" label="N° du BL fournisseur" />
          <Input name="receivedOn" type="date" label="Reçu le" defaultValue={today()} />
        </div>
        {lines.map((l, i) => (
          <fieldset key={l.seq} className="app-receive">
            <legend><span className="app-mono">{l.sku}</span> · {l.name} · <span className="app-muted">{qty(l.qty_open)} {l.unit} attendus</span></legend>
            <div className="app-formgrid app-formgrid--2">
              <Input label="Quantité acceptée" inputMode="decimal" value={rows[i]!.qty} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(i, { qty: e.target.value })} />
              <Input label={l.lot_tracked ? 'N° de lot (obligatoire)' : 'N° de lot'} value={rows[i]!.lot} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(i, { lot: e.target.value })} />
              <Input label="DLUO du lot" type="date" value={rows[i]!.expires} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(i, { expires: e.target.value })} />
              <Input label="Quantité refusée (non conforme)" inputMode="decimal" value={rows[i]!.refused} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(i, { refused: e.target.value })} />
            </div>
            {n(rows[i]!.refused) > 0 && <Input label="Motif du refus" required placeholder="Pots rayés, mauvaise teinte…" value={rows[i]!.reason}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(i, { reason: e.target.value })} />}
          </fieldset>))}
        <Checkbox label="Accepter une sur-livraison (plus que ce qui reste à recevoir)" checked={over} onChange={() => setOver(!over)} />
      </form>
    </Panel>
  );
}

function CloseForm({ o, onClose, onDone }: { o: PoDetail; onClose: () => void; onDone: (o: PoDetail) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  const received = o.lines.some((l) => Number(l.qty_received) > 0);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try { onDone(await api<PoDetail>(`/purchase-orders/${o.number}/close`, { json: { reason: f.reason } })); } catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={received ? `Solder le reliquat de ${o.number}` : `Annuler ${o.number}`}
      description={received ? 'Le reste ne sera plus attendu. La commande passe en « soldée ».' : 'Rien n’a été reçu : la commande est annulée.'}
      onClose={onClose} footer={<><Button onClick={onClose}>Retour</Button><Button variant="primary" type="submit" form="close-form">{received ? 'Solder' : 'Annuler la commande'}</Button></>}>
      <form id="close-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Textarea name="reason" label="Motif" required rows={3} placeholder="Fournisseur en rupture, quantité suffisante…" />
      </form>
    </Panel>
  );
}

// ------------------------------------------------------------------ Bon de commande imprimable
function PoPrint({ number }: { number: string }) {
  const c = useCompany();
  const [d, setD] = React.useState<PoDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { api<PoDetail>(`/purchase-orders/${number}`).then(setD).catch((e) => setError(e.message)); }, [number]);
  if (!d) return <div className="app-page">{error && <Alert tone="negative">{error}</Alert>}</div>;
  return (
    <div className="app-page">
      <Toolbar back={`#/achats/${d.number}`} missing={[]} />
      <article className="app-doc" aria-label={`Bon de commande ${d.number}`}>
        <header className="app-doc__head">
          <Seller c={c} />
          <div className="app-doc__title"><h1>Bon de commande</h1><span className="app-mono">{d.number}</span><span>du {date(d.ordered_on)}</span></div>
        </header>
        <div className="app-doc__parties">
          <div><span className="app-doc__label">Fournisseur</span><strong>{d.vendor_name}</strong>
            {d.vendor_address && <span className="app-prewrap">{d.vendor_address}</span>}{d.vendor_email && <span>{d.vendor_email}</span>}</div>
          <div><span className="app-doc__label">Livrer à</span><strong>{d.location_name}</strong>
            {d.expected_on && <span>Livraison souhaitée le {date(d.expected_on)}</span>}
            <span>Merci de rappeler {d.number} sur le BL et la facture.</span></div>
        </div>
        <table className="app-doc__table">
          <thead><tr><th>Notre réf.</th><th>Votre réf.</th><th>Désignation</th><th className="is-right">Quantité</th><th className="is-right">PU HT</th><th className="is-right">Montant HT</th></tr></thead>
          <tbody>{d.lines.map((l) => (
            <tr key={l.seq}><td className="app-mono">{l.sku}</td><td className="app-mono">{l.vendor_ref ?? ''}</td><td>{l.name}</td>
              <td className="is-right app-mono">{qty(l.qty)} {l.unit}</td><td className="is-right app-mono">{euro(l.unit_price, 3)}</td><td className="is-right app-mono">{euro(l.amount)}</td></tr>))}</tbody>
          <tfoot><tr><td colSpan={5}>Total HT</td><td className="is-right app-mono">{euro(d.total)}</td></tr></tfoot>
        </table>
        {d.notes && <p>{d.notes}</p>}
        <p className="app-doc__terms">Merci d'indiquer le n° de lot et la DLUO de chaque article sur le bon de livraison.</p>
        <Footer c={c} />
      </article>
    </div>
  );
}
