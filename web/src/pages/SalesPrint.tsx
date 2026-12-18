import React from 'react';
import { Alert, Button } from '../design-system/Formule.jsx';
import { api, euro, qty } from '../api';

// Bon de livraison et facture au format papier : « Imprimer » ouvre la fenêtre du navigateur,
// qui permet aussi d'enregistrer en PDF. Le menu et les boutons ne s'impriment pas.

interface Company { legalName: string; address: string; siren: string; vatNumber: string; legalForm: string; rcs: string; iban: string; bic: string; email: string; phone: string }
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString('fr-FR') : '—');
const EU = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']);

export function useCompany() {
  const [c, setC] = React.useState<Company | null>(null);
  React.useEffect(() => { api<{ company?: Company }>('/settings/brand').then((s) => setC(s.company ?? null)).catch(() => null); }, []);
  return c;
}

export function Toolbar({ back, missing }: { back: string; missing: string[] }) {
  return (
    <div className="app-noprint app-stack">
      <div className="app-row app-doc__toolbar">
        <Button variant="ghost" size="sm" icon="chevron-left" onClick={() => { window.location.hash = back; }}>Retour</Button>
        <Button variant="primary" icon="file-text" onClick={() => window.print()}>Imprimer ou enregistrer en PDF</Button>
      </div>
      {missing.length > 0 && <Alert tone="warning" title="En-tête incomplet">
        Il manque {missing.join(', ')}. Complétez-les dans <a href="#/parametres/societe">Paramètres › Société</a> : ces mentions sont obligatoires sur une facture.</Alert>}
    </div>
  );
}

export function Seller({ c }: { c: Company | null }) {
  if (!c) return null;
  return (
    <div className="app-doc__seller">
      <strong>{c.legalName || 'Raison sociale à compléter'}</strong>
      {c.address && <span className="app-prewrap">{c.address}</span>}
      {(c.email || c.phone) && <span>{[c.email, c.phone].filter(Boolean).join(' · ')}</span>}
    </div>
  );
}

export function Footer({ c }: { c: Company | null }) {
  if (!c) return null;
  const bits = [c.legalName, c.legalForm, c.rcs || (c.siren && `SIREN ${c.siren}`), c.vatNumber && `TVA ${c.vatNumber}`].filter(Boolean);
  return <footer className="app-doc__footer">{bits.join(' · ')}</footer>;
}

const missingOf = (c: Company | null) => (!c ? [] : [
  !c.legalName && 'la raison sociale', !c.address && 'l’adresse', !c.siren && 'le SIREN', !c.vatNumber && 'le n° de TVA']
  .filter(Boolean) as string[]);

// ------------------------------------------------------------------ Bon de livraison
interface ShipmentDoc {
  number: string; status: string; created_at: string; shipped_on: string | null; carrier: string | null; tracking: string | null; notes: string | null;
  order_number: string; order_ref: string | null; order_date: string; shipping_address: string | null; customer: string; customer_name: string;
  location_name: string;
  lines: { sku: string; name: string; ean: string | null; lot: string | null; expires_on: string | null; qty_requested: string; qty_shipped: string | null; gap_reason: string | null }[];
}

export function ShipmentPrint({ number }: { number: string }) {
  const c = useCompany();
  const [d, setD] = React.useState<ShipmentDoc | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { api<ShipmentDoc>(`/shipments/${number}`).then(setD).catch((e) => setError(e.message)); }, [number]);
  if (!d) return <div className="app-page">{error && <Alert tone="negative">{error}</Alert>}</div>;
  const shipped = d.status === 'shipped';
  const total = d.lines.reduce((s, l) => s + Number(shipped ? l.qty_shipped ?? 0 : l.qty_requested), 0);
  return (
    <div className="app-page">
      <Toolbar back={`#/ventes/${d.order_number}`} missing={[]} />
      <article className="app-doc" aria-label={`Bon de livraison ${d.number}`}>
        <header className="app-doc__head">
          <Seller c={c} />
          <div className="app-doc__title">
            <h1>Bon de livraison</h1>
            <span className="app-mono">{d.number}</span>
            <span>{shipped ? `Expédié le ${date(d.shipped_on)}` : `Préparé le ${date(d.created_at)}`}</span>
          </div>
        </header>
        <div className="app-doc__parties">
          <div><span className="app-doc__label">Livrer à</span><strong>{d.customer_name}</strong>
            <span className="app-prewrap">{d.shipping_address ?? 'Adresse de livraison à préciser'}</span></div>
          <div><span className="app-doc__label">Références</span>
            <span>Commande {d.order_number} du {date(d.order_date)}</span>
            {d.order_ref && <span>Votre commande : {d.order_ref}</span>}
            <span>Départ : {d.location_name}</span>
            {d.carrier && <span>Transporteur : {d.carrier}{d.tracking ? ` · suivi ${d.tracking}` : ''}</span>}</div>
        </div>
        <table className="app-doc__table">
          <thead><tr><th>Référence</th><th>Désignation</th><th>Lot</th><th>DLUO</th><th className="is-right">{shipped ? 'Livré' : 'À préparer'}</th>{!shipped && <th className="is-right">Préparé</th>}</tr></thead>
          <tbody>{d.lines.map((l, i) => (
            <tr key={i}>
              <td className="app-mono">{l.sku}</td><td>{l.name}{l.gap_reason && shipped ? <em className="app-doc__gap"> · écart : {qty(Number(l.qty_requested) - Number(l.qty_shipped))} non livré ({l.gap_reason})</em> : null}</td>
              <td className="app-mono">{l.lot ?? '—'}</td><td className="app-mono">{date(l.expires_on)}</td>
              <td className="is-right app-mono">{qty(shipped ? l.qty_shipped : l.qty_requested)}</td>{!shipped && <td className="app-doc__tick" />}
            </tr>))}</tbody>
          <tfoot><tr><td colSpan={4}>Total des unités</td><td className="is-right app-mono">{qty(total)}</td>{!shipped && <td />}</tr></tfoot>
        </table>
        {d.notes && <p>Note : {d.notes}</p>}
        <div className="app-doc__sign"><div>Préparé par</div><div>Reçu en bon état par le client (date, nom, signature)</div></div>
        <Footer c={c} />
      </article>
    </div>
  );
}

// ------------------------------------------------------------------ Facture
interface InvoiceDoc {
  number: string; kind: 'invoice' | 'deposit'; issued_on: string; due_on: string; total_net: string; total_tax: string; total_gross: string; paid: string; credited: string; balance: string; currency: string;
  customer: string; customer_name: string; customer_country: string | null; customer_vat: string | null; customer_address: string | null;
  order_number: string | null; order_ref: string | null; order_date: string | null; payment_term_label: string | null;
  shipments: string[];
  lines: { sku: string | null; name: string; lot: string | null; qty: string; unit_price: string; discount_percent: string; vat_rate: string; amount_net: string }[];
  vat: { rate: number; base: number; tax: number }[];
  installments: { seq: number; due_on: string; amount: string }[];
  payments: { received_on: string; amount: string; deposit: boolean }[];
}

export function InvoicePrint({ number }: { number: string }) {
  const c = useCompany();
  const [d, setD] = React.useState<InvoiceDoc | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { api<InvoiceDoc>(`/invoices/${number}`).then(setD).catch((e) => setError(e.message)); }, [number]);
  if (!d) return <div className="app-page">{error && <Alert tone="negative">{error}</Alert>}</div>;
  const country = d.customer_country ?? 'FR';
  const exemption = country === 'FR' ? null
    : EU.has(country) ? 'Exonération de TVA, article 262 ter I du CGI : autoliquidation par le preneur.'
    : 'Exonération de TVA, article 262 I du CGI : exportation hors Union européenne.';
  const deposits = d.payments.filter((p) => p.deposit).reduce((s, p) => s + Number(p.amount), 0);
  return (
    <div className="app-page">
      <Toolbar back={`#/ventes/factures/${d.number}`} missing={missingOf(c)} />
      <article className="app-doc" aria-label={`Facture ${d.number}`}>
        <header className="app-doc__head">
          <Seller c={c} />
          <div className="app-doc__title">
            <h1>{d.kind === 'deposit' ? 'Facture d’acompte' : 'Facture'}</h1>
            <span className="app-mono">{d.number}</span>
            <span>Émise le {date(d.issued_on)}</span>
          </div>
        </header>
        <div className="app-doc__parties">
          <div><span className="app-doc__label">Facturer à</span><strong>{d.customer_name}</strong>
            {d.customer_address && <span className="app-prewrap">{d.customer_address}</span>}
            {d.customer_vat && <span>N° TVA : {d.customer_vat}</span>}
            <span>Code client : {d.customer}</span></div>
          <div><span className="app-doc__label">Références</span>
            {d.order_number && <span>Commande {d.order_number} du {date(d.order_date)}</span>}
            {d.order_ref && <span>Votre commande : {d.order_ref}</span>}
            {d.shipments.length > 0 && <span>Livraison : {d.shipments.join(', ')}</span>}</div>
        </div>
        <table className="app-doc__table">
          <thead><tr><th>Référence</th><th>Désignation</th><th>Lot</th><th className="is-right">Qté</th><th className="is-right">PU HT</th><th className="is-right">Remise</th><th className="is-right">TVA</th><th className="is-right">Montant HT</th></tr></thead>
          <tbody>{d.lines.map((l, i) => (
            <tr key={i}>
              <td className="app-mono">{l.sku ?? ''}</td><td>{l.name}</td><td className="app-mono">{l.lot ?? (l.sku ? '—' : '')}</td>
              <td className="is-right app-mono">{qty(l.qty)}</td><td className="is-right app-mono">{euro(l.unit_price)}</td>
              <td className="is-right app-mono">{Number(l.discount_percent) ? (Number(l.discount_percent) === 100 ? 'offert' : `${qty(l.discount_percent)} %`) : ''}</td>
              <td className="is-right app-mono">{qty(l.vat_rate)} %</td><td className="is-right app-mono">{euro(l.amount_net)}</td>
            </tr>))}</tbody>
        </table>
        <div className="app-doc__totals">
          <table>
            <tbody>
              <tr><td>Total HT</td><td className="is-right app-mono">{euro(d.total_net)}</td></tr>
              {d.vat.map((v) => <tr key={v.rate}><td>TVA {qty(v.rate)} % sur {euro(v.base)}</td><td className="is-right app-mono">{euro(v.tax)}</td></tr>)}
              <tr className="is-strong"><td>Total TTC</td><td className="is-right app-mono">{euro(d.total_gross)}</td></tr>
              {deposits > 0 && <tr><td>Acompte déjà reçu</td><td className="is-right app-mono">− {euro(deposits)}</td></tr>}
              {deposits > 0 && <tr className="is-strong"><td>Net à payer</td><td className="is-right app-mono">{euro(Number(d.total_gross) - deposits)}</td></tr>}
            </tbody>
          </table>
        </div>
        <section className="app-doc__terms">
          {exemption && <p>{exemption}</p>}
          <p><strong>Échéance{d.installments.length > 1 ? 's' : ''}</strong>{d.payment_term_label ? ` (${d.payment_term_label})` : ''} : {d.installments.length
            ? d.installments.map((i) => `${euro(i.amount)} le ${date(i.due_on)}`).join(' ; ')
            : date(d.due_on)}.</p>
          {(c?.iban) && <p>Règlement par virement : IBAN {c.iban}{c.bic ? ` · BIC ${c.bic}` : ''}. Merci de rappeler le n° {d.number}.</p>}
          <p>Pas d'escompte pour paiement anticipé. En cas de retard, pénalités au taux de trois fois le taux d'intérêt légal,
            et indemnité forfaitaire pour frais de recouvrement de 40 € (articles L441-10 et D441-5 du Code de commerce).</p>
        </section>
        <Footer c={c} />
      </article>
    </div>
  );
}
