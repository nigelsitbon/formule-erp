import React from 'react';
import { Alert, Badge, Button, Checkbox, EmptyState, Input, Select, Table } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { api } from '../api';

// Paramètres > Conditions de paiement : comptant, 30 jours, 45 jours fin de mois, acompte avant enlèvement…
// Une condition = des échéances qui font 100 %. Une échéance « avant enlèvement » bloque l'envoi tant qu'elle n'est pas payée.
// Dès qu'une commande utilise une condition, ses échéances ne changent plus (l'acompte exigé de la commande bougerait) :
// on en crée une nouvelle et on retire l'ancienne. Le libellé reste modifiable.

type Basis = 'order' | 'invoice' | 'end_of_month';
interface Installment { percent: number; days: number; basis: Basis; beforeShipment: boolean }
interface Term { code: string; label: string; active: boolean; orders: number; customers: number; installments: Installment[] }
interface Draft { percent: string; days: string; basis: Basis; beforeShipment: boolean }

const BASIS: { value: Basis; label: string }[] = [
  { value: 'invoice', label: 'jours date de facture' },
  { value: 'end_of_month', label: 'jours fin de mois' },
  { value: 'order', label: 'jours date de commande' },
];

export function installmentText(i: Installment) {
  if (i.beforeShipment) return `${i.percent} % avant enlèvement`;
  if (!i.days && i.basis !== 'end_of_month') return `${i.percent} % ${i.basis === 'order' ? 'à la commande' : 'à réception de facture'}`;
  return `${i.percent} % à ${i.days} ${BASIS.find((b) => b.value === i.basis)!.label}`;
}

export function PaymentTerms({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = React.useState<Term[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState<Term | 'new' | null>(null);
  React.useEffect(() => { api<Term[]>('/payment-terms').then(setRows).catch((e) => setError(e.message)); }, []);

  async function toggle(t: Term) {
    setError(null);
    try { setRows(await api<Term[]>(`/payment-terms/${t.code}`, { method: 'PUT', json: { active: !t.active } })); }
    catch (e) { setError((e as Error).message); }
  }
  if (!rows) return error ? <Alert tone="negative">{error}</Alert> : <EmptyState title="Chargement…" />;
  return (
    <div className="app-stack">
      <p className="app-muted">
        Chaque client a ses conditions, reprises sur ses commandes. Une échéance « avant enlèvement » bloque l'envoi
        tant que l'acompte n'est pas reçu (la direction ou la comptabilité peut lever le blocage, avec un motif).
      </p>
      {canEdit && <div className="app-toolbar"><Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Nouvelle condition</Button></div>}
      {error && <Alert tone="negative" onClose={() => setError(null)}>{error}</Alert>}
      <Table density="compact" rowKey="code" rows={rows} columns={[
        { key: 'code', label: 'Code', mono: true },
        { key: 'label', label: 'Libellé', primary: true, render: (t: Term) => <span className="app-row">{t.label}{!t.active && <Badge>Retirée</Badge>}</span> },
        { key: 'installments', label: 'Échéances', render: (t: Term) => t.installments.map(installmentText).join(' · ') },
        { key: 'customers', label: 'Clients', align: 'right' as const, mono: true },
        { key: 'orders', label: 'Commandes', align: 'right' as const, mono: true },
      ]}
        actions={canEdit ? (t: Term) => <span className="app-row">
          <Button size="sm" variant="ghost" icon="pencil" onClick={() => setEditing(t)}>Modifier</Button>
          <Button size="sm" variant="ghost" onClick={() => toggle(t)}>{t.active ? 'Retirer' : 'Remettre'}</Button>
        </span> : undefined} />
      {editing && <TermForm term={editing === 'new' ? null : editing} onClose={() => setEditing(null)}
        onSaved={(r) => { setRows(r); setEditing(null); }} />}
    </div>
  );
}

function TermForm({ term, onClose, onSaved }: { term: Term | null; onClose: () => void; onSaved: (rows: Term[]) => void }) {
  const locked = !!term && term.orders > 0;
  const [code, setCode] = React.useState(term?.code ?? '');
  const [label, setLabel] = React.useState(term?.label ?? '');
  const [lines, setLines] = React.useState<Draft[]>(term
    ? term.installments.map((i) => ({ percent: String(i.percent), days: String(i.days), basis: i.basis, beforeShipment: i.beforeShipment }))
    : [{ percent: '100', days: '30', basis: 'invoice', beforeShipment: false }]);
  const [error, setError] = React.useState<string | null>(null);
  const n = (x: string) => Number(x.replace(',', '.')) || 0;
  const total = lines.reduce((s, l) => s + n(l.percent), 0);
  const set = (k: number, patch: Partial<Draft>) => setLines(lines.map((l, j) => (j === k ? { ...l, ...patch } : l)));

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!locked && Math.abs(total - 100) > 0.001) { setError(`Les échéances font ${total} % : il faut 100 %.`); return; }
    const installments = lines.map((l) => ({ percent: n(l.percent), days: l.beforeShipment ? 0 : Math.round(n(l.days)), basis: l.beforeShipment ? 'order' : l.basis, beforeShipment: l.beforeShipment }));
    try {
      onSaved(term
        ? await api<Term[]>(`/payment-terms/${term.code}`, { method: 'PUT', json: { label, ...(locked ? {} : { installments }) } })
        : await api<Term[]>('/payment-terms', { json: { code, label, installments } }));
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={term ? `Modifier ${term.code}` : 'Nouvelle condition de paiement'} onClose={onClose}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="term-form">Enregistrer</Button></>}>
      <form id="term-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        {!term && <Input label="Code" value={code} required maxLength={12} hint="Court, sans espace : AC40, 60FM…"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCode(e.target.value.toUpperCase())} />}
        <Input label="Libellé (imprimé sur les factures)" value={label} required
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setLabel(e.target.value)} />
        {locked && <Alert tone="info">Utilisée sur {term!.orders} commande{term!.orders > 1 ? 's' : ''} : ses échéances ne changent plus.
          Pour d'autres échéances, créez une nouvelle condition et retirez celle-ci.</Alert>}
        <fieldset className="app-stack" disabled={locked}>
          <legend className="fm-text-label">Échéances</legend>
          {lines.map((l, k) => (
            <div key={k} className="app-row app-wrap">
              <Input label="Part (%)" inputMode="decimal" value={l.percent} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(k, { percent: e.target.value })} />
              <Checkbox label="Avant enlèvement" checked={l.beforeShipment} onChange={() => set(k, { beforeShipment: !l.beforeShipment })} />
              {!l.beforeShipment && <>
                <Input label="Jours" inputMode="numeric" value={l.days} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set(k, { days: e.target.value })} />
                <Select label="Compté depuis" options={BASIS} value={l.basis} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => set(k, { basis: e.target.value as Basis })} />
              </>}
              {lines.length > 1 && <Button size="sm" variant="ghost" icon="trash-2" onClick={() => setLines(lines.filter((_, j) => j !== k))}>Retirer</Button>}
            </div>))}
          {lines.length < 6 && <div><Button size="sm" icon="plus" onClick={() => setLines([...lines, { percent: String(Math.max(0, 100 - total)), days: '30', basis: 'invoice', beforeShipment: false }])}>Ajouter une échéance</Button></div>}
          <p className={Math.abs(total - 100) > 0.001 ? 'app-warn app-small' : 'app-muted app-small'}>Total : {total} %{Math.abs(total - 100) > 0.001 ? ' (il faut 100 %)' : ''}.</p>
        </fieldset>
      </form>
    </Panel>
  );
}
