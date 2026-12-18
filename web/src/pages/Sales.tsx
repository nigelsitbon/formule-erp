import React from 'react';
import { Alert, Badge, Button, Checkbox, DataList, EmptyState, Input, PageHeader, Select, Table, Tabs, Textarea } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { api, euro, qty } from '../api';
import { ArticlePicker } from '../components/ArticlePicker';
import { go, type Me } from '../App';
import { InvoicePrint, ShipmentPrint } from './SalesPrint';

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
  if (route[1] === 'bl' && route[2]) return <ShipmentPrint number={route[2]} />;
  if (route[1] === 'factures' && route[2] && route[3] === 'imprimer') return <InvoicePrint number={route[2]} />;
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
interface Customer { code: string; name: string; country: string | null; channel: string | null; blocked: boolean; payment_term: string | null; shipping_address: string | null }
interface Term { code: string; label: string; active: boolean; installments: { percent: number; days: number; basis: string; beforeShipment: boolean }[] }
interface CatItem { sku: string; name: string; kind?: string; range_name: string | null; unit_price: string | null; available: string }
interface Draft { sku: string; qty: string; discount: string; free: boolean }
const emptyLine = (): Draft => ({ sku: '', qty: '', discount: '', free: false });

interface OrderDetail {
  number: string; status: Status; ordered_on: string; customer: string; customer_name: string; country: string | null; channel: string; location: string;
  external_ref: string | null; notes: string | null; salesperson: string | null; total_net: number; total_tax: number; total_gross: number; to_invoice: boolean;
  payment_term: string | null; payment_term_label: string | null; shipping_address: string | null;
  deposit: { percent: number; required: number; received: number; invoiced: number; missing: number; blocking: boolean; waived: { at: string; reason: string } | null };
  deposits: { received_on: string; amount: string; method: string | null; bank_ref: string | null; unallocated: string }[];
  lines: { seq: number; sku: string; name: string; qty: string; qty_shipped: string; qty_cancelled: string; qty_reserved: string; qty_preparing: string; qty_backorder: number; qty_invoiced: string;
    available: string; unit_price: string; discount_percent: string; is_free: boolean; free_rule: string | null; free_rule_id: string | null; vat_rate: string; amount_net: number }[];
  free_goods: { hints: { ruleId: string; rule: string; message: string; canRoundUp?: boolean }[]; off: { id: string; name: string }[]; rounded_up: { id: string; name: string }[] };
  shipments: Shipment[];
  invoices: { number: string; kind: 'invoice' | 'deposit'; issued_on: string; due_on: string; total_gross: string; balance: string }[];
}

type ShipStatus = 'to_prepare' | 'shipped' | 'cancelled';
interface Shipment { number: string; status: ShipStatus; shipped_on: string | null; created_at: string; carrier: string | null; tracking: string | null;
  lines: { sku: string; name: string; lot: string | null; qty_requested: number; qty_shipped: number | null; qty: number; gap_reason: string | null;
    gap_action: GapAction | null; gap_resolution: { found: number; missing: number; damaged: number } | null; gap_note: string | null }[] }
type GapAction = 'kept' | 'quarantine' | 'missing' | 'damaged';
// Ce que devient le non-parti : la personne qui confirme choisit selon ce que dit le dépôt. Par défaut, on vérifie.
const GAP_ACTIONS: { value: GapAction; label: string }[] = [
  { value: 'quarantine', label: 'À vérifier : mis de côté, plus vendable en attendant' },
  { value: 'kept', label: 'Resté en rayon (pas préparé, camion plein)' },
  { value: 'missing', label: 'Introuvable : sortir du stock' },
  { value: 'damaged', label: 'Abîmé : passer en défectueux' },
];
const SHIP_STATUS: Record<ShipStatus, { label: string; tone: 'neutral' | 'accent' | 'warning' | 'positive' | 'negative' }> = {
  to_prepare: { label: 'À préparer au dépôt', tone: 'warning' },
  shipped: { label: 'Parti', tone: 'positive' },
  cancelled: { label: 'Annulé', tone: 'negative' },
};

function OrderForm({ me, existing }: { me: Me; existing?: OrderDetail }) {
  const [customers, setCustomers] = React.useState<Customer[]>([]);
  const [channels, setChannels] = React.useState<{ code: string; name: string }[]>([]);
  const [cust, setCust] = React.useState(existing?.customer ?? '');
  const [channel, setChannel] = React.useState(existing?.channel ?? '');
  const [ref, setRef] = React.useState(existing?.external_ref ?? '');
  const [terms, setTerms] = React.useState<Term[]>([]);
  const [term, setTerm] = React.useState(existing?.payment_term ?? '');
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
  React.useEffect(() => { void loadCustomers(); api<{ code: string; name: string }[]>('/channels').then(setChannels); api<Term[]>('/payment-terms').then(setTerms).catch(() => null); }, []);
  React.useEffect(() => { // le canal suit le client tant qu'on ne l'a pas choisi à la main
    const c = customers.find((x) => x.code === cust);
    if (c && !existing) { setChannel(c.channel ?? (c.country && c.country !== 'FR' ? 'EXPORT' : 'FRANCE')); setTerm(c.payment_term ?? ''); }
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
      const body = { customer: cust, channel, externalRef: ref || undefined, notes: notes || undefined, paymentTerm: term || undefined,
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
        <Select label="Conditions de paiement" value={term} placeholder="Celles du client" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setTerm(e.target.value)}
          hint={terms.find((t) => t.code === term)?.installments.some((i) => i.beforeShipment) ? 'Acompte avant enlèvement : la commande ne partira pas avant de l’avoir reçu.' : undefined}
          options={terms.filter((t) => t.active || t.code === term).map((t) => ({ value: t.code, label: t.label }))} />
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
  const [terms, setTerms] = React.useState<Term[]>([]);
  React.useEffect(() => { api<Term[]>('/payment-terms').then(setTerms).catch(() => null); }, []);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const code = f.code!.trim().toUpperCase();
      await api('/parties', { json: { code, name: f.name, roles: [f.role], country: f.country!.toUpperCase() || undefined, email: f.email || undefined,
        channelCode: f.role === 'distributor' || (f.country && f.country.toUpperCase() !== 'FR') ? 'EXPORT' : undefined,
        paymentTerm: f.term || undefined, vatNumber: f.vat || undefined,
        billingAddress: f.billing || undefined, shippingAddress: f.shipping || undefined } });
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
        <Select name="term" label="Conditions de paiement" defaultValue="30J" options={terms.filter((t) => t.active).map((t) => ({ value: t.code, label: t.label }))}
          hint="Avec un acompte avant enlèvement, la commande ne part pas tant qu'il n'est pas reçu." />
        <Input name="vat" label="N° de TVA intracommunautaire" hint="Client européen hors France : imprimé sur la facture (autoliquidation)." />
        <Textarea name="billing" label="Adresse de facturation" rows={3} />
        <Textarea name="shipping" label="Adresse de livraison" rows={3} hint="Laissez vide si c'est la même." />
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
  const [panel, setPanel] = React.useState<{ kind: 'deposit' | 'waiver' | 'deposit-invoice' } | { kind: 'confirm'; shipment: Shipment }
    | { kind: 'gap'; shipment: string; line: Shipment['lines'][number] } | null>(null);
  const load = React.useCallback(() => api<OrderDetail>(`/orders/${number}`).then(setO).catch((e) => setError(e.message)), [number]);
  React.useEffect(() => { void load(); setEditing(false); }, [load]);

  async function act(path: string, after?: (r: { number?: string }) => void, json?: object) {
    setBusy(true); setError(null);
    try { const r = await api<OrderDetail & { number: string }>(path.startsWith('/') ? path : `/orders/${number}/${path}`, { method: 'POST', ...(json ? { json } : {}) }); if (after) after(r); else setO(r); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  if (!o) return <div className="app-page">{error ? <Alert tone="negative">{error}</Alert> : <PageHeader title={number} description="Chargement…" />}</div>;
  if (editing) return <OrderForm me={me} existing={o} />;

  const canSell = me.permissions.sales === 'edit';
  const canInvoice = me.permissions.invoicing === 'edit';
  const open = ['confirmed', 'in_progress'].includes(o.status);
  const reserved = o.lines.reduce((s, l) => s + Number(l.qty_reserved), 0);
  const freeReserved = o.lines.reduce((s, l) => s + Number(l.qty_reserved) - Number(l.qty_preparing), 0);
  const backorder = o.lines.reduce((s, l) => s + l.qty_backorder, 0);
  const dep = o.deposit;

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
          {open && canSell && freeReserved > 0 && <Button variant="primary" icon="package" disabled={busy || dep.blocking}
            onClick={() => act('shipments', (r) => setO((r as unknown as { order: OrderDetail }).order))}>Préparer l'envoi</Button>}
          {open && canInvoice && !o.invoices.some((i) => i.kind === 'invoice') && <Button disabled={busy} onClick={() => setPanel({ kind: 'deposit-invoice' })}>Facture d'acompte</Button>}
          {o.to_invoice && canInvoice && <Button variant={open && freeReserved > 0 ? 'secondary' : 'primary'} disabled={busy}
            onClick={() => act('invoice', (r) => go(`ventes/factures/${r.number}`))}>Facturer les envois</Button>}
          {(o.status === 'draft' || open) && canSell && <Button variant="ghost" disabled={busy} onClick={() => act('cancel')}>
            {o.status === 'in_progress' ? 'Solder le reliquat' : 'Annuler'}</Button>}
        </div>} />
      {error && <Alert tone="negative">{error}</Alert>}
      {dep.percent > 0 && o.status !== 'cancelled' && (dep.blocking
        ? <Alert tone="warning" title={`Acompte attendu avant enlèvement : ${euro(dep.missing)}`}
            action={canInvoice ? <div className="app-row">
              <Button size="sm" variant="primary" onClick={() => setPanel({ kind: 'deposit' })}>Enregistrer l'acompte</Button>
              <Button size="sm" variant="ghost" onClick={() => setPanel({ kind: 'waiver' })}>Lever le blocage</Button></div> : undefined}>
            Les conditions « {o.payment_term_label} » demandent {qty(dep.percent)} % du TTC ({euro(dep.required)}) avant l'envoi. Reçu : {euro(dep.received)}.
            {dep.invoiced > 0 ? ` Facturé en acompte : ${euro(dep.invoiced)}.` : ' Si le client a besoin d’une facture pour payer, faites une facture d’acompte.'}
            {!canInvoice && ' La comptabilité enregistre l’acompte dès réception ; l’envoi se débloque alors.'}
          </Alert>
        : <p className="app-muted app-small">{dep.waived
            ? `Blocage d'acompte levé : ${dep.waived.reason}.`
            : `Acompte avant enlèvement reçu : ${euro(dep.received)} sur ${euro(dep.required)} attendus.`}</p>)}
      {open && backorder > 0 && <Alert tone="warning" title={`${qty(backorder)} unité${backorder > 1 ? 's' : ''} en reliquat`}>
        Le stock manque pour une partie de la commande. Elle sera réservée automatiquement au prochain envoi si le stock est arrivé.</Alert>}

      <DataList items={[
        { label: 'Date', value: date(o.ordered_on) },
        { label: 'Référence client', value: o.external_ref ?? '—' },
        { label: 'Commercial', value: o.salesperson ?? '—' },
        { label: 'Conditions de paiement', value: o.payment_term_label ?? '—' },
        { label: 'Livraison', value: o.shipping_address ? <span className="app-prewrap">{o.shipping_address}</span> : '—' },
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
          { key: 'qty_preparing', label: 'Au dépôt', align: 'right' as const, mono: true, render: (l: OrderDetail['lines'][number]) => (Number(l.qty_preparing) ? qty(l.qty_preparing) : '—') },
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
        <h2 className="fm-text-heading">Bons de livraison</h2>
        {o.shipments.map((sh) => <ShipmentCard key={sh.number} sh={sh} canSell={canSell} busy={busy}
          canStock={me.permissions.stock === 'edit' || canSell}
          onResolve={(line) => setPanel({ kind: 'gap', shipment: sh.number, line })}
          onConfirm={() => setPanel({ kind: 'confirm', shipment: sh })}
          onCancel={() => act(`/shipments/${sh.number}/cancel`)} />)}
      </section>}

      {o.invoices.length > 0 && <section className="app-section">
        <h2 className="fm-text-heading">Factures</h2>
        <Table density="compact" rowKey="number" rows={o.invoices} columns={[
          { key: 'number', label: 'N°', mono: true, render: (i: OrderDetail['invoices'][number]) => <span className="app-row"><a className="app-rowlink" href={`#/ventes/factures/${i.number}`}>{i.number}</a>{i.kind === 'deposit' && <Badge>Acompte</Badge>}</span> },
          { key: 'issued_on', label: 'Émise le', mono: true, primary: true, render: (i: OrderDetail['invoices'][number]) => date(i.issued_on) },
          { key: 'due_on', label: 'Échéance', mono: true, render: (i: OrderDetail['invoices'][number]) => date(i.due_on) },
          { key: 'total_gross', label: 'Total TTC', align: 'right' as const, mono: true, render: (i: OrderDetail['invoices'][number]) => euro(i.total_gross) },
          { key: 'balance', label: 'Reste dû', align: 'right' as const, mono: true, render: (i: OrderDetail['invoices'][number]) => euro(i.balance) },
        ]} />
      </section>}
      {panel?.kind === 'deposit' && <DepositForm o={o} onClose={() => setPanel(null)} onDone={(r) => { setO(r); setPanel(null); }} />}
      {panel?.kind === 'waiver' && <WaiverForm o={o} onClose={() => setPanel(null)} onDone={(r) => { setO(r); setPanel(null); }} />}
      {panel?.kind === 'confirm' && <ConfirmShipmentForm sh={panel.shipment} onClose={() => setPanel(null)} onDone={(r) => { setO(r); setPanel(null); }} />}
      {panel?.kind === 'gap' && <GapForm shipment={panel.shipment} line={panel.line} onClose={() => setPanel(null)} onDone={(r) => { setO(r); setPanel(null); }} />}
      {panel?.kind === 'deposit-invoice' && <DepositInvoiceForm o={o} onClose={() => setPanel(null)} onDone={(n) => go(`ventes/factures/${n}`)} />}
    </div>
  );
}

// ------------------------------------------------------------------ Facture
interface InvoiceDetail {
  number: string; kind: 'invoice' | 'deposit'; issued_on: string; due_on: string; total_net: string; total_tax: string; total_gross: string; credited: string; paid: string; balance: string;
  customer: string; customer_name: string; order_number: string | null; status: string;
  lines: { sku: string | null; name: string; lot: string | null; qty: string; unit_price: string; discount_percent: string; vat_rate: string; amount_net: string }[];
  credit_notes: { number: string; issued_on: string; reason: string; total_gross: string }[];
  payments: { received_on: string; amount: string; method: string | null; deposit: boolean }[];
  installments: { seq: number; due_on: string; amount: string }[];
  payment_term_label: string | null;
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
      <PageHeader title={<span className="app-row">{inv.kind === 'deposit' ? 'Facture d’acompte' : 'Facture'} {inv.number}<Badge tone={st.tone}>{st.label}</Badge></span>}
        description={`${inv.customer_name} · émise le ${date(inv.issued_on)} · échéance ${date(inv.due_on)}`}
        actions={<div className="app-row">
          <Button variant="ghost" icon="file-text" onClick={() => go(`ventes/factures/${inv.number}/imprimer`)}>Imprimer</Button>
          {canEdit && Number(inv.balance) > 0 && <Button variant="primary" onClick={() => setModal('payment')}>Enregistrer un paiement</Button>}
          {canEdit && <Button onClick={() => setModal('credit')}>Faire un avoir</Button>}
        </div>} />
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
      {inv.installments.length > 0 && <section className="app-section">
        <h2 className="fm-text-heading">Échéances{inv.payment_term_label ? ` · ${inv.payment_term_label}` : ''}</h2>
        <Table density="compact" rowKey="seq" rows={inv.installments} columns={[
          { key: 'due_on', label: 'Échéance', mono: true, primary: true, render: (i: InvoiceDetail['installments'][number]) => date(i.due_on) },
          { key: 'amount', label: 'Montant TTC', align: 'right' as const, mono: true, render: (i: InvoiceDetail['installments'][number]) => euro(i.amount) },
        ]} />
      </section>}
      {(inv.credit_notes.length > 0 || inv.payments.length > 0) && <section className="app-section">
        <h2 className="fm-text-heading">Avoirs et paiements</h2>
        <Table density="compact" rowKey="k" rows={[
          ...inv.credit_notes.map((c) => ({ k: c.number, date: c.issued_on, what: `Avoir ${c.number}`, detail: c.reason, amount: c.total_gross })),
          ...inv.payments.map((p, i) => ({ k: `p${i}`, date: p.received_on, what: p.deposit ? 'Acompte reçu sur la commande' : 'Paiement', detail: p.method ?? '', amount: p.amount })),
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
  // Seules les lignes d'article se créditent ligne à ligne (pas les lignes d'acompte ni leurs déductions).
  const skus = [...new Map(inv.lines.filter((l): l is typeof l & { sku: string } => !!l.sku).map((l) => [l.sku, l.name])).entries()];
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

// ------------------------------------------------------------------ Bons de livraison
// Un BL part « à préparer » au dépôt, puis le dépôt confirme ce qui est parti. Un écart reste écrit sur le BL.
function ShipmentCard({ sh, canSell, canStock, busy, onConfirm, onCancel, onResolve }: { sh: Shipment; canSell: boolean; canStock: boolean; busy: boolean;
  onConfirm: () => void; onCancel: () => void; onResolve: (l: Shipment['lines'][number]) => void }) {
  const st = SHIP_STATUS[sh.status];
  const gaps = sh.lines.filter((l) => l.gap_reason);
  return (
    <div className="app-shipment">
      <div className="app-shipment__head">
        <span className="app-row"><span className="app-mono">{sh.number}</span><Badge tone={st.tone}>{st.label}</Badge></span>
        <span className="app-muted app-small">
          {sh.status === 'shipped' ? `Parti le ${date(sh.shipped_on)}` : `Créé le ${date(sh.created_at)}`}
          {sh.carrier ? ` · ${sh.carrier}` : ''}{sh.tracking ? ` · suivi ${sh.tracking}` : ''}
        </span>
        <span className="app-shipment__actions">
          <Button size="sm" variant="ghost" icon="file-text" onClick={() => go(`ventes/bl/${sh.number}`)}>Imprimer</Button>
          {sh.status === 'to_prepare' && canSell && <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Annuler le BL</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={onConfirm}>Confirmer le départ</Button>
          </>}
        </span>
      </div>
      <Table density="compact" rowKey={(l: Shipment['lines'][number]) => `${l.sku}-${l.lot}`} rows={sh.lines} columns={[
        { key: 'sku', label: 'Référence', mono: true },
        { key: 'name', label: 'Désignation', primary: true },
        { key: 'lot', label: 'Lot', mono: true, render: (l: Shipment['lines'][number]) => l.lot ?? '—' },
        { key: 'qty_requested', label: 'Demandé', align: 'right' as const, mono: true, render: (l: Shipment['lines'][number]) => qty(l.qty_requested) },
        { key: 'qty_shipped', label: 'Parti', align: 'right' as const, mono: true, render: (l: Shipment['lines'][number]) =>
          l.qty_shipped === null ? '—' : <span className={l.gap_reason ? 'app-warn' : undefined}>{qty(l.qty_shipped)}</span> },
      ]} />
      {gaps.map((g) => {
        const n = Number(g.qty_requested) - Number(g.qty_shipped);
        const what = `${g.sku}${g.lot ? ` lot ${g.lot}` : ''} : ${qty(n)} non parti (${g.gap_reason})`;
        const open = g.gap_action === 'quarantine' && !g.gap_resolution;
        return (
          <div key={`gap-${g.sku}-${g.lot}`} className="app-row app-wrap app-small">
            <span className={open ? 'app-warn' : 'app-muted'}>{what}. {gapOutcome(g)}</span>
            {open && canStock && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onResolve(g)}>Régler l'écart</Button>}
          </div>);
      })}
    </div>
  );
}

function ConfirmShipmentForm({ sh, onClose, onDone }: { sh: Shipment; onClose: () => void; onDone: (o: OrderDetail) => void }) {
  const [served, setServed] = React.useState<string[]>(sh.lines.map((l) => String(Number(l.qty_requested))));
  const [reasons, setReasons] = React.useState<string[]>(sh.lines.map(() => ''));
  const [actions, setActions] = React.useState<GapAction[]>(sh.lines.map(() => 'quarantine'));
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const lines = sh.lines.map((l, i) => {
      const q = Number(served[i]!.replace(',', '.')) || 0;
      return { sku: l.sku, lot: l.lot ?? undefined, qty: q, reason: reasons[i] || undefined, action: q < Number(l.qty_requested) ? actions[i] : undefined };
    });
    if (lines.some((l, i) => l.qty > Number(sh.lines[i]!.qty_requested))) { setError('Une quantité dépasse ce qui était demandé sur le bon.'); return; }
    try {
      onDone(await api<OrderDetail>(`/shipments/${sh.number}/confirm`, { json: {
        lines, shippedOn: f.shippedOn || undefined, carrier: f.carrier || undefined, tracking: f.tracking || undefined } }));
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={`Confirmer le départ de ${sh.number}`} description="Saisissez ce qui est réellement parti. Ce qui manque revient en reliquat sur la commande, avec son motif, et le stock suit ce que vous choisissez."
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="ship-form">Confirmer</Button></>}>
      <form id="ship-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        {sh.lines.map((l, i) => {
          const short = (Number(served[i]!.replace(',', '.')) || 0) < Number(l.qty_requested);
          return (
            <div key={`${l.sku}-${l.lot}`} className="app-stack app-stack--tight">
              <Input label={`${l.sku}${l.lot ? ` · lot ${l.lot}` : ''} · ${qty(l.qty_requested)} demandé`} inputMode="decimal" value={served[i]}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setServed(served.map((v, j) => (j === i ? e.target.value : v)))} />
              {short && <>
                <Select label="Le non-parti" options={GAP_ACTIONS} value={actions[i]}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setActions(actions.map((v, j) => (j === i ? e.target.value as GapAction : v)))} />
                <Input label="Motif de l'écart" placeholder="Casse, manquant au dépôt…" value={reasons[i]}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setReasons(reasons.map((v, j) => (j === i ? e.target.value : v)))} />
              </>}
            </div>);
        })}
        <Input name="shippedOn" type="date" label="Parti le" defaultValue={new Date().toISOString().slice(0, 10)} />
        <Input name="carrier" label="Transporteur" defaultValue={sh.carrier ?? ''} />
        <Input name="tracking" label="N° de suivi" />
      </form>
    </Panel>
  );
}

function DepositForm({ o, onClose, onDone }: { o: OrderDetail; onClose: () => void; onDone: (o: OrderDetail) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try { onDone(await api<OrderDetail>(`/orders/${o.number}/deposits`, { json: { amount: f.amount, method: f.method, receivedOn: f.receivedOn || undefined, bankRef: f.bankRef || undefined } })); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={`Acompte sur ${o.number}`} description={o.deposit.invoiced > 0 ? 'Il paie la facture d’acompte, puis il est déduit de la facture finale.' : "Il sera déduit d'office de la facture."} onClose={onClose}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="deposit-form">Enregistrer</Button></>}>
      <form id="deposit-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input name="amount" label="Montant reçu (€)" defaultValue={o.deposit.missing.toFixed(2)} inputMode="decimal" required />
        <Select name="method" label="Moyen" defaultValue="virement" options={[
          { value: 'virement', label: 'Virement' }, { value: 'cheque', label: 'Chèque' }, { value: 'carte', label: 'Carte' }]} />
        <Input name="bankRef" label="Référence bancaire" />
        <Input name="receivedOn" type="date" label="Reçu le" defaultValue={new Date().toISOString().slice(0, 10)} />
      </form>
    </Panel>
  );
}

function WaiverForm({ o, onClose, onDone }: { o: OrderDetail; onClose: () => void; onDone: (o: OrderDetail) => void }) {
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try { onDone(await api<OrderDetail>(`/orders/${o.number}/deposit-waiver`, { json: { reason: f.reason } })); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title="Laisser partir sans l'acompte" description="Le motif et votre nom restent dans l'historique de la commande." onClose={onClose}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="waiver-form">Lever le blocage</Button></>}>
      <form id="waiver-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Textarea name="reason" label="Motif" required rows={3} placeholder="Client de confiance, virement annoncé…" />
      </form>
    </Panel>
  );
}

function gapOutcome(g: Shipment['lines'][number]) {
  if (g.gap_action === 'kept') return 'Resté en rayon, revenu en reliquat.';
  if (g.gap_action === 'missing') return 'Sorti du stock (introuvable).';
  if (g.gap_action === 'damaged') return 'Passé en défectueux.';
  if (g.gap_action === 'quarantine' && g.gap_resolution) {
    const r = g.gap_resolution;
    return `Écart réglé : ${[r.found && `${qty(r.found)} retrouvé`, r.missing && `${qty(r.missing)} manquant`, r.damaged && `${qty(r.damaged)} abîmé`].filter(Boolean).join(', ')}${g.gap_note ? ` (${g.gap_note})` : ''}.`;
  }
  if (g.gap_action === 'quarantine') return 'Mis de côté en « écarts à vérifier » : plus vendable tant qu’il n’est pas réglé.';
  return 'Revenu en reliquat sur la commande.';
}

// Régler un écart mis de côté : on répartit la quantité entre retrouvé, introuvable et abîmé.
function GapForm({ shipment, line, onClose, onDone }: { shipment: string; line: Shipment['lines'][number]; onClose: () => void; onDone: (o: OrderDetail) => void }) {
  const total = Number(line.qty_requested) - Number(line.qty_shipped);
  const [v, setV] = React.useState({ found: String(total), missing: '0', damaged: '0' });
  const [note, setNote] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const n = (x: string) => Number(x.replace(',', '.')) || 0;
  const sum = n(v.found) + n(v.missing) + n(v.damaged);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (Math.abs(sum - total) > 1e-9) { setError(`Répartissez exactement ${qty(total)}.`); return; }
    try {
      onDone(await api<OrderDetail>(`/shipments/${shipment}/gaps`, { json: { sku: line.sku, lot: line.lot ?? undefined,
        found: n(v.found), missing: n(v.missing), damaged: n(v.damaged), note: note || undefined } }));
    } catch (err) { setError((err as Error).message); }
  }
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <Panel title={`Régler l'écart · ${line.sku}${line.lot ? ` lot ${line.lot}` : ''}`}
      description={`${qty(total)} non parti sur ${shipment} (${line.gap_reason}). Ce qui est retrouvé redevient vendable ; le reste sort du stock ou passe en défectueux.`}
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="gap-form">Régler</Button></>}>
      <form id="gap-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input label="Retrouvé, remis en rayon" inputMode="decimal" value={v.found} onChange={set('found')} />
        <Input label="Introuvable, sorti du stock" inputMode="decimal" value={v.missing} onChange={set('missing')} />
        <Input label="Abîmé, passé en défectueux" inputMode="decimal" value={v.damaged} onChange={set('damaged')} />
        <Input label="Motif" value={note} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNote(e.target.value)}
          placeholder="Inventaire du dépôt, réclamation transporteur…" hint={n(v.missing) > 0 ? 'Obligatoire pour un manquant.' : undefined} />
        <p className={Math.abs(sum - total) > 1e-9 ? 'app-warn app-small' : 'app-muted app-small'}>Réparti : {qty(sum)} sur {qty(total)}.</p>
      </form>
    </Panel>
  );
}

// Facture d'acompte : par défaut la part « avant enlèvement » des conditions de paiement.
function DepositInvoiceForm({ o, onClose, onDone }: { o: OrderDetail; onClose: () => void; onDone: (number: string) => void }) {
  const [percent, setPercent] = React.useState(o.deposit.percent ? String(o.deposit.percent) : '');
  const [error, setError] = React.useState<string | null>(null);
  const p = Number(percent.replace(',', '.')) || 0;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try { onDone((await api<{ number: string }>(`/orders/${o.number}/deposit-invoice`, { json: { percent: p } })).number); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={`Facture d'acompte sur ${o.number}`}
      description="Une vraie facture, numérotée à la suite des autres. L'acompte reçu la paie ; elle est déduite ensuite de la facture des marchandises."
      onClose={onClose} footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="dep-inv-form" disabled={p <= 0}>Émettre la facture</Button></>}>
      <form id="dep-inv-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input label="Part de la commande (%)" inputMode="decimal" value={percent} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPercent(e.target.value)}
          hint={`Environ ${euro(o.total_gross * p / 100)} TTC sur ${euro(o.total_gross)}.${o.deposit.invoiced ? ` Déjà facturé en acompte : ${euro(o.deposit.invoiced)}.` : ''}`} />
        <p className="app-muted app-small">Une facture émise ne se modifie plus : en cas d'erreur, on fait un avoir.</p>
      </form>
    </Panel>
  );
}
