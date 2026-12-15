import React from 'react';
import { Alert, Badge, Button, Checkbox, DataList, EmptyState, Input, PageHeader, Select, Table, Tabs } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { api, euro, qty } from '../api';
import { ArticlePicker } from '../components/ArticlePicker';
import { go, type Me } from '../App';

// Ventes : devis → commande (stock réservé) → envois → factures → avoirs et encaissements.

type Status = 'draft' | 'confirmed' | 'in_progress' | 'closed' | 'cancelled';
const STATUS: Record<Status, { label: string; tone: 'neutral' | 'accent' | 'warning' | 'positive' | 'negative' }> = {
  draft: { label: 'Devis', tone: 'neutral' },
  confirmed: { label: 'Confirmée', tone: 'accent' },
  in_progress: { label: 'Expédiée en partie', tone: 'warning' },
  closed: { label: 'Soldée', tone: 'positive' },
  cancelled: { label: 'Annulée', tone: 'negative' },
};
const INV_STATUS: Record<string, { label: string; tone: 'neutral' | 'warning' | 'positive' | 'negative' }> = {
  open: { label: 'À encaisser', tone: 'neutral' },
  overdue: { label: 'En retard', tone: 'negative' },
  paid: { label: 'Payée', tone: 'positive' },
};
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString('fr-FR') : '—');

export function Sales({ me, route }: { me: Me; route: string[] }) {
  if (route[1] === 'nouvelle') return <OrderForm me={me} />;
  if (route[1] === 'factures' && route[2]) return <InvoicePage me={me} number={route[2]} />;
  if (route[1] && route[1] !== 'factures') return <OrderPage me={me} number={route[1]} />;
  return <SalesList me={me} tab={route[1] === 'factures' ? 'factures' : undefined} />;
}

// ------------------------------------------------------------------ Liste
interface OrderRow { number: string; status: Status; ordered_on: string; customer: string; customer_name: string; channel: string; total_net: string; qty: string; qty_shipped: string; external_ref: string | null }
interface InvoiceRow { number: string; issued_on: string; due_on: string; total_gross: string; balance: string; customer_name: string; order_number: string | null; status: string }

function SalesList({ me, tab: initial }: { me: Me; tab?: string }) {
  const seeInvoices = me.permissions.invoicing !== 'none';
  const [tab, setTab] = React.useState(initial ?? 'orders');
  const [orders, setOrders] = React.useState<OrderRow[] | null>(null);
  const [invoices, setInvoices] = React.useState<InvoiceRow[] | null>(null);
  React.useEffect(() => { api<OrderRow[]>('/orders').then(setOrders); if (seeInvoices) api<InvoiceRow[]>('/invoices').then(setInvoices); }, [seeInvoices]);

  const filter = (s: Status[]) => (orders ?? []).filter((o) => s.includes(o.status));
  const groups: Record<string, Status[]> = { quotes: ['draft'], orders: ['confirmed', 'in_progress'], done: ['closed', 'cancelled'] };
  const tabs = [
    { id: 'orders', label: `Commandes en cours (${filter(groups.orders!).length})` },
    { id: 'quotes', label: `Devis (${filter(groups.quotes!).length})` },
    { id: 'done', label: 'Soldées' },
    ...(seeInvoices ? [{ id: 'factures', label: `Factures${invoices ? ` (${invoices.filter((i) => i.status !== 'paid').length} à encaisser)` : ''}` }] : []),
  ];
  const canCreate = me.permissions.sales === 'edit';

  return (
    <div className="app-page">
      <PageHeader title="Ventes" description="Devis, commandes, envois et factures."
        actions={canCreate ? <Button variant="primary" icon="plus" onClick={() => go('ventes/nouvelle')}>Nouvelle commande</Button> : undefined} />
      <Tabs label="Ventes" items={tabs} value={tab} onChange={setTab} />
      {tab !== 'factures' && <Table density="compact" rowKey="number" rows={filter(groups[tab]!)} loading={!orders}
        empty={<EmptyState icon="file-text" title={tab === 'quotes' ? 'Aucun devis' : 'Aucune commande'}
          description="Une commande commence par un devis : saisissez-le, puis confirmez-le pour réserver le stock."
          action={canCreate ? <Button variant="primary" icon="plus" onClick={() => go('ventes/nouvelle')}>Nouvelle commande</Button> : undefined} />}
        columns={[
          { key: 'number', label: 'N°', mono: true, render: (o: OrderRow) => <a className="app-rowlink" href={`#/ventes/${o.number}`}>{o.number}</a> },
          { key: 'customer_name', label: 'Client', primary: true },
          { key: 'ordered_on', label: 'Date', mono: true, render: (o: OrderRow) => date(o.ordered_on) },
          { key: 'channel', label: 'Canal' },
          { key: 'status', label: 'Statut', render: (o: OrderRow) => <Badge tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Badge> },
          { key: 'shipped', label: 'Expédié', align: 'right' as const, mono: true, render: (o: OrderRow) => `${qty(o.qty_shipped)} / ${qty(o.qty)}` },
          { key: 'total_net', label: 'Total HT', align: 'right' as const, mono: true, render: (o: OrderRow) => euro(o.total_net) },
        ]} />}
      {tab === 'factures' && <Table density="compact" rowKey="number" rows={invoices ?? []} loading={!invoices}
        empty={<EmptyState icon="file-text" title="Aucune facture" description="Une facture se crée depuis une commande expédiée." />}
        columns={[
          { key: 'number', label: 'N°', mono: true, render: (i: InvoiceRow) => <a className="app-rowlink" href={`#/ventes/factures/${i.number}`}>{i.number}</a> },
          { key: 'customer_name', label: 'Client', primary: true },
          { key: 'issued_on', label: 'Émise le', mono: true, render: (i: InvoiceRow) => date(i.issued_on) },
          { key: 'due_on', label: 'Échéance', mono: true, render: (i: InvoiceRow) => date(i.due_on) },
          { key: 'status', label: 'Statut', render: (i: InvoiceRow) => <Badge tone={INV_STATUS[i.status]!.tone}>{INV_STATUS[i.status]!.label}</Badge> },
          { key: 'total_gross', label: 'Total TTC', align: 'right' as const, mono: true, render: (i: InvoiceRow) => euro(i.total_gross) },
          { key: 'balance', label: 'Reste dû', align: 'right' as const, mono: true, render: (i: InvoiceRow) => euro(i.balance) },
        ]} />}
    </div>
  );
}

// ------------------------------------------------------------------ Saisie rapide
interface Customer { code: string; name: string; country: string | null; channel: string | null; blocked: boolean }
interface CatItem { sku: string; name: string; kind?: string; range_name: string | null; unit_price: string | null; available: string }
interface Draft { sku: string; qty: string; discount: string; free: boolean }
const emptyLine = (): Draft => ({ sku: '', qty: '', discount: '', free: false });

interface OrderDetail {
  number: string; status: Status; ordered_on: string; customer: string; customer_name: string; country: string | null; channel: string; location: string;
  external_ref: string | null; notes: string | null; salesperson: string | null; total_net: number; total_tax: number; total_gross: number; to_invoice: boolean;
  lines: { seq: number; sku: string; name: string; qty: string; qty_shipped: string; qty_cancelled: string; qty_reserved: string; qty_backorder: number; qty_invoiced: string;
    available: string; unit_price: string; discount_percent: string; is_free: boolean; free_rule: string | null; free_rule_id: string | null; vat_rate: string; amount_net: number }[];
  free_goods: { hints: { ruleId: string; rule: string; message: string; canRoundUp?: boolean }[]; off: { id: string; name: string }[]; rounded_up: { id: string; name: string }[] };
  shipments: { number: string; shipped_on: string; lines: { sku: string; lot: string | null; qty: string }[] }[];
  invoices: { number: string; issued_on: string; due_on: string; total_gross: string; balance: string }[];
}

function OrderForm({ me, existing }: { me: Me; existing?: OrderDetail }) {
  const [customers, setCustomers] = React.useState<Customer[]>([]);
  const [channels, setChannels] = React.useState<{ code: string; name: string }[]>([]);
  const [cust, setCust] = React.useState(existing?.customer ?? '');
  const [channel, setChannel] = React.useState(existing?.channel ?? '');
  const [ref, setRef] = React.useState(existing?.external_ref ?? '');
  const [notes, setNotes] = React.useState(existing?.notes ?? '');
  const [catalogue, setCatalogue] = React.useState<CatItem[]>([]);
  const [lines, setLines] = React.useState<Draft[]>(existing
    ? [...existing.lines.filter((l) => !l.free_rule).map((l) => ({ sku: l.sku, qty: String(Number(l.qty)), discount: l.is_free || !Number(l.discount_percent) ? '' : String(Number(l.discount_percent)), free: l.is_free })), emptyLine()]
    : [emptyLine()]);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [newCustomer, setNewCustomer] = React.useState(false);
  const refs = React.useRef<(HTMLInputElement | null)[]>([]);

  const loadCustomers = () => api<Customer[]>('/customers').then(setCustomers);
  React.useEffect(() => { void loadCustomers(); api<{ code: string; name: string }[]>('/channels').then(setChannels); }, []);
  React.useEffect(() => { // le canal suit le client tant qu'on ne l'a pas choisi à la main
    const c = customers.find((x) => x.code === cust);
    if (c && !existing) setChannel(c.channel ?? (c.country && c.country !== 'FR' ? 'EXPORT' : 'FRANCE'));
  }, [cust, customers]);
  React.useEffect(() => { if (channel) api<CatItem[]>(`/sales/catalogue?channel=${encodeURIComponent(channel)}`).then(setCatalogue); }, [channel]);

  const bySku = new Map(catalogue.map((c) => [c.sku, c]));
  // Recherche dans le tarif du canal : code ou mots de la désignation, avec le disponible et le prix en regard.
  const searchCatalogue = async (q: string) => {
    const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const words = fold(q).split(/\s+/).filter(Boolean);
    return catalogue.filter((c) => words.every((w) => fold(`${c.sku} ${c.name}`).includes(w))).slice(0, 12)
      .map((c) => ({ sku: c.sku, name: c.name, kind: c.kind ?? 'finished',
        extra: <span className="app-mono app-muted app-small">{qty(c.available)} dispo · {c.unit_price ? euro(c.unit_price) : 'sans prix'}</span> }));
  };
  const vat = (() => { const c = customers.find((x) => x.code === cust); return !c?.country || c.country === 'FR' ? 20 : 0; })();
  const computed = lines.map((l) => {
    const item = bySku.get(l.sku.trim());
    const q = Number(l.qty.replace(',', '.')) || 0;
    const price = item?.unit_price ? Number(item.unit_price) : null;
    const disc = l.free ? 100 : Number(l.discount.replace(',', '.')) || 0;
    return { ...l, item, q, price, amount: price === null ? 0 : Math.round(q * price * (1 - disc / 100) * 100) / 100 };
  });
  const filled = computed.filter((l) => l.sku.trim());
  const net = filled.reduce((s, l) => s + l.amount, 0);

  function update(i: number, patch: Partial<Draft>) {
    const next = lines.map((l, j) => (j === i ? { ...l, ...patch } : l));
    if (i === next.length - 1 && (next[i]!.sku || next[i]!.qty)) next.push(emptyLine());   // toujours une ligne vide en bas
    setLines(next);
  }
  const remove = (i: number) => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : [emptyLine()]);

  async function save(confirm: boolean) {
    setError(null);
    const bad = filled.find((l) => !l.item || l.q <= 0);
    if (!cust) { setError('Choisissez un client.'); return; }
    if (!filled.length) { setError('Ajoutez au moins une ligne.'); return; }
    if (bad) { setError(!bad.item ? `Référence inconnue : ${bad.sku}` : `Quantité manquante pour ${bad.sku}`); return; }
    setBusy(true);
    try {
      const body = { customer: cust, channel, externalRef: ref || undefined, notes: notes || undefined,
        lines: filled.map((l) => ({ sku: l.sku.trim(), qty: l.q, free: l.free || undefined, discountPercent: !l.free && l.discount ? Number(l.discount.replace(',', '.')) : undefined })) };
      const o = existing
        ? await api<OrderDetail>(`/orders/${existing.number}`, { method: 'PUT', json: body })
        : await api<OrderDetail>('/orders', { json: body });
      if (confirm) await api(`/orders/${o.number}/confirm`, { method: 'POST' });
      if (existing) window.dispatchEvent(new HashChangeEvent('hashchange'));
      go(`ventes/${o.number}`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go(existing ? `ventes/${existing.number}` : 'ventes')}>{existing ? existing.number : 'Ventes'}</Button></div>
      <PageHeader title={existing ? `Modifier le devis ${existing.number}` : 'Nouvelle commande'}
        description="Tapez la référence, la quantité, puis Entrée pour passer à la ligne suivante. Le prix vient du tarif du canal." />
      {error && <Alert tone="negative">{error}</Alert>}
      <div className="app-formgrid">
        <div className="app-row app-nowrap">
          <Select label="Client" value={cust} placeholder="Choisir un client" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setCust(e.target.value)}
            options={customers.map((c) => ({ value: c.code, label: `${c.name} (${c.code})`, disabled: c.blocked }))} />
          <Button variant="ghost" icon="plus" onClick={() => setNewCustomer(true)}>Client</Button>
        </div>
        <Select label="Canal et tarif" value={channel} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setChannel(e.target.value)}
          options={channels.map((c) => ({ value: c.code, label: c.name }))} />
        <Input label="Référence client" value={ref} placeholder="N° de bon de commande" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRef(e.target.value)} />
      </div>

      <div className="app-entry" role="table" aria-label="Lignes de commande">
        <div className="app-entry__head" role="row">
          <span>Référence</span><span>Désignation</span><span className="is-right">Dispo</span><span className="is-right">Quantité</span>
          <span className="is-right">Prix HT</span><span className="is-right">Remise %</span><span>Gratuit</span><span className="is-right">Montant HT</span><span />
        </div>
        {computed.map((l, i) => {
          const short = l.item && l.q > Number(l.item.available);
          return (
            <div className="app-entry__row" role="row" key={i}>
              <ArticlePicker value={l.sku} ariaLabel={`Référence ligne ${i + 1}`} placeholder={i === computed.length - 1 ? 'Ajouter…' : ''}
                inputRef={(el) => { refs.current[i * 2] = el; }}
                search={searchCatalogue}
                onChange={(v) => update(i, { sku: v.toUpperCase() })}
                onPick={(h) => { update(i, { sku: h.sku }); setTimeout(() => refs.current[i * 2 + 1]?.focus()); }}
                onEnter={() => refs.current[i * 2 + 1]?.focus()} />
              <span className={l.sku && !l.item ? 'app-warn' : 'app-ellipsis'}>{l.item?.name ?? (l.sku ? 'Référence inconnue sur ce canal' : '')}</span>
              <span className={`is-right app-mono ${short ? 'app-warn' : 'app-muted'}`}>{l.item ? qty(l.item.available) : ''}</span>
              <input className="app-cell is-right app-mono" inputMode="decimal" value={l.qty} aria-label={`Quantité ligne ${i + 1}`}
                ref={(el) => { refs.current[i * 2 + 1] = el; }}
                onChange={(e) => update(i, { qty: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setTimeout(() => refs.current[(i + 1) * 2]?.focus()); } }} />
              <span className="is-right app-mono">{l.item ? (l.price === null ? <span className="app-warn">sans prix</span> : euro(l.price)) : ''}</span>
              <input className="app-cell is-right app-mono" inputMode="decimal" value={l.free ? '' : l.discount} disabled={l.free} aria-label={`Remise ligne ${i + 1}`}
                onChange={(e) => update(i, { discount: e.target.value })} />
              <span>{l.sku && <Checkbox aria-label={`Gratuit ligne ${i + 1}`} checked={l.free} onChange={() => update(i, { free: !l.free })} />}</span>
              <span className="is-right app-mono">{l.item && l.q ? euro(l.amount) : ''}</span>
              <span>{l.sku && <button type="button" className="app-iconbtn" aria-label={`Supprimer la ligne ${i + 1}`} onClick={() => remove(i)}>×</button>}</span>
            </div>
          );
        })}
      </div>
      {filled.some((l) => l.item && l.q > Number(l.item.available)) &&
        <p className="app-muted">Les quantités en orange dépassent le disponible : à la confirmation, le manque restera en reliquat.</p>}
      <p className="app-muted app-small">Les gratuités de vos offres (6+1…) s'ajoutent toutes seules à l'enregistrement, selon les règles de Paramètres › Gratuités.
        La case « Gratuit » sert aux gestes commerciaux ponctuels.</p>

      <div className="app-totals">
        <DataList items={[
          { label: 'Total HT', value: euro(net), mono: true },
          { label: `TVA ${vat} %`, value: euro(Math.round(net * vat) / 100), mono: true },
          { label: 'Total TTC', value: euro(Math.round(net * (100 + vat)) / 100), mono: true },
        ]} />
      </div>
      <Input label="Note interne" value={notes} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNotes(e.target.value)} />
      <div className="app-actions">
        <Button disabled={busy} onClick={() => save(false)}>Enregistrer le devis</Button>
        <Button variant="primary" disabled={busy} onClick={() => save(true)}>Confirmer la commande</Button>
      </div>
      {newCustomer && <CustomerForm onClose={() => setNewCustomer(false)} onSaved={(code) => { setNewCustomer(false); void loadCustomers().then(() => setCust(code)); }} />}
    </div>
  );
}

function CustomerForm({ onClose, onSaved }: { onClose: () => void; onSaved: (code: string) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const code = f.code!.trim().toUpperCase();
      await api('/parties', { json: { code, name: f.name, roles: [f.role], country: f.country.toUpperCase() || undefined, email: f.email || undefined } });
      onSaved(code);
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title="Nouveau client" onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="customer-form">Créer</Button></>}>
      <form id="customer-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input name="name" label="Nom" required />
        <Input name="code" label="Code" required hint="Court et unique, par exemple SPA-LUMIERE" />
        <Select name="role" label="Type" defaultValue="customer" options={[{ value: 'customer', label: 'Client (institut, spa, revendeur)' }, { value: 'distributor', label: 'Distributeur export' }]} />
        <Input name="country" label="Pays (code à 2 lettres)" defaultValue="FR" maxLength={2} hint="FR : TVA 20 %. Autre pays : TVA 0 %." />
        <Input name="email" type="email" label="E-mail" />
      </form>
    </Panel>
  );
}

// ------------------------------------------------------------------ Fiche commande
function OrderPage({ me, number }: { me: Me; number: string }) {
  const [o, setO] = React.useState<OrderDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const load = React.useCallback(() => api<OrderDetail>(`/orders/${number}`).then(setO).catch((e) => setError(e.message)), [number]);
  React.useEffect(() => { void load(); setEditing(false); }, [load]);

  async function act(path: string, after?: (r: { number?: string }) => void, json?: object) {
    setBusy(true); setError(null);
    try { const r = await api<OrderDetail & { number: string }>(`/orders/${number}/${path}`, { method: 'POST', ...(json ? { json } : {}) }); if (after) after(r); else setO(r); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  if (!o) return <div className="app-page">{error ? <Alert tone="negative">{error}</Alert> : <PageHeader title={number} description="Chargement…" />}</div>;
  if (editing) return <OrderForm me={me} existing={o} />;

  const canSell = me.permissions.sales === 'edit';
  const canInvoice = me.permissions.invoicing === 'edit';
  const open = ['confirmed', 'in_progress'].includes(o.status);
  const reserved = o.lines.reduce((s, l) => s + Number(l.qty_reserved), 0);
  const backorder = o.lines.reduce((s, l) => s + l.qty_backorder, 0);

  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('ventes')}>Ventes</Button></div>
      <PageHeader title={<span className="app-row">{o.number}<Badge tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Badge></span>}
        description={`${o.customer_name} · ${o.channel} · départ ${o.location}`}
        actions={<div className="app-row">
          {o.status === 'draft' && canSell && <>
            <Button onClick={() => setEditing(true)} icon="pencil">Modifier</Button>
            <Button variant="primary" disabled={busy} onClick={() => act('confirm')}>Confirmer la commande</Button>
          </>}
          {open && canSell && reserved > 0 && <Button variant="primary" disabled={busy} onClick={() => act('ship')}>Expédier le disponible</Button>}
          {o.to_invoice && canInvoice && <Button variant={open && reserved > 0 ? 'secondary' : 'primary'} disabled={busy}
            onClick={() => act('invoice', (r) => go(`ventes/factures/${r.number}`))}>Facturer les envois</Button>}
          {(o.status === 'draft' || open) && canSell && <Button variant="ghost" disabled={busy} onClick={() => act('cancel')}>
            {o.status === 'in_progress' ? 'Solder le reliquat' : 'Annuler'}</Button>}
        </div>} />
      {error && <Alert tone="negative">{error}</Alert>}
      {open && backorder > 0 && <Alert tone="warning" title={`${qty(backorder)} unité${backorder > 1 ? 's' : ''} en reliquat`}>
        Le stock manque pour une partie de la commande. Elle sera réservée automatiquement au prochain envoi si le stock est arrivé.</Alert>}

      <DataList items={[
        { label: 'Date', value: date(o.ordered_on) },
        { label: 'Référence client', value: o.external_ref ?? '—' },
        { label: 'Commercial', value: o.salesperson ?? '—' },
        ...(o.notes ? [{ label: 'Note', value: o.notes }] : []),
      ]} />

      {o.status === 'draft' && <FreeGoodsBar o={o} canSell={canSell} busy={busy}
        toggle={(rule, off) => act('free-goods', undefined, { rule, off })}
        roundUp={(rule, on) => act('free-goods/round-up', undefined, { rule, on })} />}

      <Table density="compact" rowKey="seq" rows={o.lines} columns={[
        { key: 'sku', label: 'Référence', mono: true },
        { key: 'name', label: 'Désignation', primary: true, render: (l: OrderDetail['lines'][number]) => <span className="app-row">{l.name}{l.free_rule ? <Badge tone="accent">Offert · {l.free_rule}</Badge> : l.is_free && <Badge tone="accent">Gratuit</Badge>}</span> },
        { key: 'qty', label: 'Commandé', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => qty(l.qty) },
        ...(o.status === 'draft' ? [{ key: 'available', label: 'Dispo', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => qty(l.available) }] : [
          { key: 'qty_reserved', label: 'Réservé', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => qty(l.qty_reserved) },
          { key: 'qty_backorder', label: 'Reliquat', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => (l.qty_backorder ? <span className="app-warn">{qty(l.qty_backorder)}</span> : '—') },
          { key: 'qty_shipped', label: 'Expédié', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => qty(l.qty_shipped) },
        ]),
        { key: 'unit_price', label: 'Prix HT', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => euro(l.unit_price) },
        { key: 'discount_percent', label: 'Remise', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => (Number(l.discount_percent) ? `${qty(l.discount_percent)} %` : '—') },
        { key: 'amount_net', label: 'Montant HT', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => euro(l.amount_net) },
      ]} />
      <div className="app-totals">
        <DataList items={[
          { label: 'Total HT', value: euro(o.total_net), mono: true },
          { label: 'TVA', value: euro(o.total_tax), mono: true },
          { label: 'Total TTC', value: euro(o.total_gross), mono: true },
        ]} />
      </div>

      {o.shipments.length > 0 && <section className="app-section">
        <h2 className="fm-text-heading">Envois</h2>
        <Table density="compact" rowKey={(r: { key: string }) => r.key}
          rows={o.shipments.flatMap((s) => s.lines.map((l, i) => ({ key: `${s.number}-${i}`, number: i ? '' : s.number, shipped_on: i ? '' : date(s.shipped_on), ...l })))}
          columns={[
            { key: 'number', label: 'Bon de livraison', mono: true },
            { key: 'shipped_on', label: 'Date', mono: true },
            { key: 'sku', label: 'Référence', mono: true, primary: true },
            { key: 'lot', label: 'Lot', mono: true, render: (r: { lot: string | null }) => r.lot ?? '—' },
            { key: 'qty', label: 'Quantité', align: 'right' as const, mono: true, render: (r: { qty: string }) => qty(r.qty) },
          ]} />
      </section>}

      {o.invoices.length > 0 && <section className="app-section">
        <h2 className="fm-text-heading">Factures</h2>
        <Table density="compact" rowKey="number" rows={o.invoices} columns={[
          { key: 'number', label: 'N°', mono: true, render: (i: OrderDetail['invoices'][number]) => <a className="app-rowlink" href={`#/ventes/factures/${i.number}`}>{i.number}</a> },
          { key: 'issued_on', label: 'Émise le', mono: true, primary: true, render: (i: OrderDetail['invoices'][number]) => date(i.issued_on) },
          { key: 'due_on', label: 'Échéance', mono: true, render: (i: OrderDetail['invoices'][number]) => date(i.due_on) },
          { key: 'total_gross', label: 'Total TTC', align: 'right' as const, mono: true, render: (i: OrderDetail['invoices'][number]) => euro(i.total_gross) },
          { key: 'balance', label: 'Reste dû', align: 'right' as const, mono: true, render: (i: OrderDetail['invoices'][number]) => euro(i.balance) },
        ]} />
      </section>}
    </div>
  );
}

// ------------------------------------------------------------------ Facture
interface InvoiceDetail {
  number: string; issued_on: string; due_on: string; total_net: string; total_tax: string; total_gross: string; credited: string; paid: string; balance: string;
  customer: string; customer_name: string; order_number: string | null; status: string;
  lines: { sku: string; name: string; lot: string | null; qty: string; unit_price: string; discount_percent: string; vat_rate: string; amount_net: string }[];
  credit_notes: { number: string; issued_on: string; reason: string; total_gross: string }[];
  payments: { received_on: string; amount: string; method: string | null }[];
}

function InvoicePage({ me, number }: { me: Me; number: string }) {
  const [inv, setInv] = React.useState<InvoiceDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [modal, setModal] = React.useState<'payment' | 'credit' | null>(null);
  React.useEffect(() => { api<InvoiceDetail>(`/invoices/${number}`).then(setInv).catch((e) => setError(e.message)); }, [number]);
  if (!inv) return <div className="app-page">{error ? <Alert tone="negative">{error}</Alert> : <PageHeader title={number} description="Chargement…" />}</div>;
  const canEdit = me.permissions.invoicing === 'edit';
  const st = INV_STATUS[inv.status]!;

  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go(inv.order_number ? `ventes/${inv.order_number}` : 'ventes/factures')}>{inv.order_number ?? 'Factures'}</Button></div>
      <PageHeader title={<span className="app-row">Facture {inv.number}<Badge tone={st.tone}>{st.label}</Badge></span>}
        description={`${inv.customer_name} · émise le ${date(inv.issued_on)} · échéance ${date(inv.due_on)}`}
        actions={canEdit ? <div className="app-row">
          {Number(inv.balance) > 0 && <Button variant="primary" onClick={() => setModal('payment')}>Enregistrer un paiement</Button>}
          <Button onClick={() => setModal('credit')}>Faire un avoir</Button>
        </div> : undefined} />
      {error && <Alert tone="negative">{error}</Alert>}
      <Table density="compact" rowKey={(l: InvoiceDetail['lines'][number]) => `${l.sku}-${l.lot}`} rows={inv.lines} columns={[
        { key: 'sku', label: 'Référence', mono: true },
        { key: 'name', label: 'Désignation', primary: true },
        { key: 'lot', label: 'Lot', mono: true, render: (l: InvoiceDetail['lines'][number]) => l.lot ?? '—' },
        { key: 'qty', label: 'Quantité', align: 'right' as const, mono: true, render: (l: InvoiceDetail['lines'][number]) => qty(l.qty) },
        { key: 'unit_price', label: 'Prix HT', align: 'right' as const, mono: true, render: (l: InvoiceDetail['lines'][number]) => euro(l.unit_price) },
        { key: 'discount_percent', label: 'Remise', align: 'right' as const, mono: true, render: (l: InvoiceDetail['lines'][number]) => (Number(l.discount_percent) ? `${qty(l.discount_percent)} %` : '—') },
        { key: 'vat_rate', label: 'TVA', align: 'right' as const, mono: true, render: (l: InvoiceDetail['lines'][number]) => `${qty(l.vat_rate)} %` },
        { key: 'amount_net', label: 'Montant HT', align: 'right' as const, mono: true, render: (l: InvoiceDetail['lines'][number]) => euro(l.amount_net) },
      ]} />
      <div className="app-totals">
        <DataList items={[
          { label: 'Total HT', value: euro(inv.total_net), mono: true },
          { label: 'TVA', value: euro(inv.total_tax), mono: true },
          { label: 'Total TTC', value: euro(inv.total_gross), mono: true },
          ...(Number(inv.credited) ? [{ label: 'Avoirs', value: `− ${euro(inv.credited)}`, mono: true }] : []),
          ...(Number(inv.paid) ? [{ label: 'Encaissé', value: `− ${euro(inv.paid)}`, mono: true }] : []),
          { label: 'Reste dû', value: euro(inv.balance), mono: true },
        ]} />
      </div>
      {(inv.credit_notes.length > 0 || inv.payments.length > 0) && <section className="app-section">
        <h2 className="fm-text-heading">Avoirs et paiements</h2>
        <Table density="compact" rowKey="k" rows={[
          ...inv.credit_notes.map((c) => ({ k: c.number, date: c.issued_on, what: `Avoir ${c.number}`, detail: c.reason, amount: c.total_gross })),
          ...inv.payments.map((p, i) => ({ k: `p${i}`, date: p.received_on, what: 'Paiement', detail: p.method ?? '', amount: p.amount })),
        ].sort((a, b) => a.date.localeCompare(b.date))} columns={[
          { key: 'date', label: 'Date', mono: true, render: (r: { date: string }) => date(r.date) },
          { key: 'what', label: 'Opération', primary: true },
          { key: 'detail', label: 'Détail' },
          { key: 'amount', label: 'Montant TTC', align: 'right' as const, mono: true, render: (r: { amount: string }) => euro(r.amount) },
        ]} />
      </section>}
      {modal === 'payment' && <PaymentForm inv={inv} onClose={() => setModal(null)} onDone={(r) => { setInv(r); setModal(null); }} />}
      {modal === 'credit' && <CreditForm inv={inv} onClose={() => setModal(null)} onDone={(r) => { setInv(r); setModal(null); }} />}
    </div>
  );
}

function PaymentForm({ inv, onClose, onDone }: { inv: InvoiceDetail; onClose: () => void; onDone: (i: InvoiceDetail) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try { onDone(await api<InvoiceDetail>(`/invoices/${inv.number}/payments`, { json: { amount: f.amount, method: f.method, receivedOn: f.receivedOn || undefined } })); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={`Paiement sur ${inv.number}`} onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="pay-form">Enregistrer</Button></>}>
      <form id="pay-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input name="amount" label="Montant reçu (€)" defaultValue={Number(inv.balance).toFixed(2)} inputMode="decimal" required />
        <Select name="method" label="Moyen" defaultValue="virement" options={[
          { value: 'virement', label: 'Virement' }, { value: 'prelevement', label: 'Prélèvement SEPA' }, { value: 'cheque', label: 'Chèque' }, { value: 'carte', label: 'Carte' }]} />
        <Input name="receivedOn" type="date" label="Reçu le" defaultValue={new Date().toISOString().slice(0, 10)} />
      </form>
    </Panel>
  );
}

function CreditForm({ inv, onClose, onDone }: { inv: InvoiceDetail; onClose: () => void; onDone: (i: InvoiceDetail) => void }) {
  const skus = [...new Map(inv.lines.map((l) => [l.sku, l.name])).entries()];
  const [qtys, setQtys] = React.useState<Record<string, string>>({});
  const [restock, setRestock] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const lines = Object.entries(qtys).filter(([, q]) => Number(q.replace(',', '.')) > 0).map(([sku, q]) => ({ sku, qty: Number(q.replace(',', '.')) }));
    try {
      const r = await api<{ invoice: InvoiceDetail }>(`/invoices/${inv.number}/credit-notes`, { json: {
        reason: f.reason, lines: lines.length ? lines : undefined, restock, restockLocation: restock ? f.location || undefined : undefined } });
      onDone(r.invoice);
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={`Avoir sur ${inv.number}`} description="Laissez les quantités vides pour créditer toute la facture."
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="credit-form">Créer l'avoir</Button></>}>
      <form id="credit-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input name="reason" label="Motif" required placeholder="Colis endommagé, erreur de prix…" />
        {skus.map(([sku, name]) => <Input key={sku} label={`${sku} · ${name}`} inputMode="decimal" placeholder="Quantité à créditer"
          value={qtys[sku] ?? ''} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setQtys({ ...qtys, [sku]: e.target.value })} />)}
        <Checkbox label="La marchandise revient en stock" checked={restock} onChange={() => setRestock(!restock)} />
        {restock && <Input name="location" label="Entrepôt de retour (code)" placeholder="Laissez vide pour l'entrepôt principal" />}
      </form>
    </Panel>
  );
}

// Offres appliquées d'office au devis, conseils pour atteindre la tranche suivante, et offres retirées.
function FreeGoodsBar({ o, canSell, busy, toggle, roundUp }: { o: OrderDetail; canSell: boolean; busy: boolean;
  toggle: (rule: string, off: boolean) => void; roundUp: (rule: string, on: boolean) => void }) {
  const applied = [...new Map(o.lines.filter((l) => l.free_rule_id).map((l) => [l.free_rule_id!, l.free_rule!])).entries()];
  if (!applied.length && !o.free_goods.hints.length && !o.free_goods.off.length) return null;
  const rounded = new Set(o.free_goods.rounded_up.map((r) => r.id));
  const roundable = new Set(o.free_goods.hints.filter((h) => h.canRoundUp).map((h) => h.ruleId));
  return (
    <div className="app-offers">
      {applied.map(([id, name]) => (
        <div key={id} className="app-offers__row">
          <Badge tone="accent">Offre appliquée</Badge><span>{name}{rounded.has(id) && <span className="app-muted"> · tranches entamées offertes</span>}</span>
          {canSell && <span className="app-offers__actions">
            {rounded.has(id) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => roundUp(id, false)}>Annuler l'arrondi</Button>}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => toggle(id, true)}>Retirer de ce devis</Button>
          </span>}
        </div>))}
      {o.free_goods.off.map((r) => (
        <div key={r.id} className="app-offers__row app-muted">
          <Badge>Retirée</Badge><span>{r.name}</span>
          {canSell && <Button size="sm" variant="ghost" disabled={busy} onClick={() => toggle(r.id, false)}>Remettre</Button>}
        </div>))}
      {o.free_goods.hints.map((h, i) => <div key={i} className="app-offers__row app-offers__hint"><Badge tone="warning">Conseil</Badge><span>{h.message}</span></div>)}
      {canSell && [...roundable].map((id) => (
        <div key={`r-${id}`} className="app-offers__row app-muted">
          <span>Geste commercial : offrir aussi les tranches entamées de « {o.free_goods.hints.find((h) => h.ruleId === id)!.rule} ».</span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => roundUp(id, true)}>Arrondir au-dessus</Button>
        </div>))}
    </div>
  );
}
