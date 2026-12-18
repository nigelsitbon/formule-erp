import React from 'react';
import { Alert, Badge, Button, DataList, EmptyState, PageHeader, Table, Tabs } from '../design-system/Formule.jsx';
import { api, euro, qty } from '../api';
import { go, type Me } from '../App';
import { kindLabel, kindTone } from '../kinds';

// Confiance d'une nomenclature reprise d'un ancien logiciel (déduite des ordres de fabrication).
const CONFIDENCE = {
  sure: { tone: 'positive', label: 'Sûre' },
  probable: { tone: 'neutral', label: 'Probable' },
  to_check: { tone: 'warning', label: 'À vérifier' },
} as const;

interface Line { sku: string; name: string; kind?: string; qty: string; unit: string | null; unitPrice?: string | number | null; priceFrom?: string }
interface Bom { id: string; version: number; name: string | null; subcontractor: string | null; processing_cost?: string; components_cost?: string; unit_cost?: string; missing_prices?: number; recorded_prices?: number; source?: string | null; confidence?: 'sure' | 'probable' | 'to_check' | null; lines: Line[] }
interface Sheet {
  product: { sku: string; legacy_ref?: string | null; name: string; kind: string; ean: string | null; range_name: string | null; volume: string | null; volume_unit: string | null; lot_tracked: boolean };
  suppliers?: { vendor: string; vendor_name: string; vendor_ref: string | null; unit_price: string; moq: string | null; packaging: string | null; is_default: boolean }[];
  boms?: Bom[];
  prices?: { channel: string; unit_price: string; valid_from: string; ratio?: number | null; suggested?: number | null }[];
  ref_cost?: number | null;
  avg_cost?: string | null;
  stock?: { location: string; lot: string | null; qty: string }[];
}

// Les onglets se construisent avec ce que le serveur a envoyé : un bloc absent n'a pas d'onglet.
export function ProductSheet({ sku }: { sku: string; me: Me }) {
  const [sheet, setSheet] = React.useState<Sheet | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState('general');
  React.useEffect(() => { setSheet(null); api<Sheet>(`/products/${encodeURIComponent(sku)}`).then(setSheet).catch((e) => setError(e.message)); }, [sku]);

  const back = <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('catalogue')}>Catalogue</Button></div>;
  if (error) return <div className="app-page">{back}<Alert tone="negative">{error}</Alert></div>;
  if (!sheet) return <div className="app-page">{back}<PageHeader title={sku} description="Chargement…" /></div>;

  const { product: p } = sheet;
  const tabs = [
    { id: 'general', label: 'Général' },
    ...(sheet.boms ? [{ id: 'boms', label: 'Nomenclatures' }] : []),
    ...(sheet.prices ? [{ id: 'prices', label: 'Prix de vente' }] : []),
    ...(sheet.suppliers ? [{ id: 'suppliers', label: 'Achats' }] : []),
    ...(sheet.stock ? [{ id: 'stock', label: 'Stock' }] : []),
  ];
  const current = tabs.some((t) => t.id === tab) ? tab : 'general';
  const seeCosts = !!sheet.boms?.some((b) => b.unit_cost !== undefined);

  return (
    <div className="app-page">
      {back}
      <PageHeader title={p.name} description={<span className="app-row"><span className="app-mono">{p.sku}</span>{p.legacy_ref && p.legacy_ref !== p.sku && <span className="app-muted">ancienne réf. <span className="app-mono">{p.legacy_ref}</span></span>}<Badge tone={kindTone(p.kind)}>{kindLabel(p.kind)}</Badge></span>} />
      <Tabs label="Sections de la fiche" items={tabs} value={current} onChange={setTab} />

      {current === 'general' && <DataList items={[
        { label: 'Code', value: p.sku, mono: true },
        ...(p.legacy_ref ? [{ label: 'Ancienne référence', value: p.legacy_ref, mono: true }] : []),
        { label: 'Gamme', value: p.range_name ?? '—' },
        { label: 'Contenance', value: p.volume ? `${qty(p.volume)} ${p.volume_unit ?? ''}` : '—', mono: true },
        { label: 'EAN', value: p.ean ?? '—', mono: true },
        { label: 'Suivi par lot', value: p.lot_tracked ? 'Oui' : 'Non' },
      ]} />}

      {current === 'boms' && (sheet.boms!.length === 0
        ? <EmptyState icon="flask-conical" title="Aucune nomenclature" description="Ce produit n'a pas encore de composition chez un façonnier." />
        : sheet.boms!.map((b) => (
          <section key={b.id} className="app-section">
            <div className="app-sectionhead">
              <h2 className="fm-text-heading">{b.subcontractor ? `Chez ${b.subcontractor}` : 'Fabrication interne'} <span className="app-muted app-mono">v{b.version}</span></h2>
              {seeCosts && <div className="app-row">
                {b.recorded_prices ? <span title="Composants sans tarif fournisseur : leur coût enregistré dans l'ancien logiciel est utilisé en attendant.">
                  <Badge tone="neutral">{b.recorded_prices} coût{b.recorded_prices > 1 ? 's' : ''} repris de BC</Badge></span> : null}
                {b.missing_prices ? <Badge tone="warning">{b.missing_prices} prix manquant{b.missing_prices > 1 ? 's' : ''}</Badge> : null}
                <span className="app-muted">Façon <span className="app-mono">{euro(b.processing_cost, 3)}</span></span>
                <span className="fm-text-subheading">Coût de revient <span className="app-mono">{euro(b.unit_cost, 3)}</span></span>
              </div>}
            </div>
            {b.source && <p className="app-row app-muted app-small">
              {b.confidence && <Badge tone={CONFIDENCE[b.confidence].tone}>{CONFIDENCE[b.confidence].label}</Badge>}
              <span>{b.source}</span>
            </p>}
            <Table density="compact" rowKey="sku" rows={b.lines} columns={[
              { key: 'sku', label: 'Composant', mono: true, render: (l: Line) => <a className="app-rowlink" href={`#/catalogue/${encodeURIComponent(l.sku)}`}>{l.sku}</a> },
              { key: 'name', label: 'Désignation', primary: true, render: (l: Line) => <span className="app-row">{l.name}{l.kind && ['finished', 'kit', 'bulk'].includes(l.kind) && <Badge tone={kindTone(l.kind)}>{kindLabel(l.kind)}</Badge>}</span> },
              { key: 'qty', label: 'Quantité', align: 'right' as const, mono: true, render: (l: Line) => `${qty(l.qty)} ${l.unit ?? ''}` },
              ...(b.lines.some((l) => 'unitPrice' in l) ? [{ key: 'unitPrice', label: 'Prix unitaire', align: 'right' as const, mono: true, render: (l: Line) => <span title={l.priceFrom === 'recorded' ? 'Coût repris de BC, sans tarif fournisseur' : undefined}
                className={l.priceFrom === 'recorded' ? 'app-muted' : undefined}>{euro(l.unitPrice, 3)}{l.priceFrom === 'recorded' ? ' *' : ''}</span> }] : []),
            ]} />
          </section>
        )))}

      {current === 'prices' && <Table density="compact" rowKey="channel" rows={sheet.prices!}
        empty={<EmptyState icon="file-text" title="Aucun prix" description="Ajoutez les prix par canal dans le fichier d'import." />}
        columns={[
          { key: 'channel', label: 'Canal', primary: true },
          { key: 'unit_price', label: 'Prix HT', align: 'right' as const, mono: true, render: (r: { unit_price: string }) => euro(r.unit_price) },
          ...(seeCosts ? [{ key: 'ratio', label: 'Coefficient', align: 'right' as const, mono: true, render: (r: { ratio?: number | null }) => (r.ratio ? `× ${r.ratio.toLocaleString('fr-FR')}` : '—') }] : []),
          ...(sheet.prices!.some((x) => x.suggested != null) ? [{ key: 'suggested', label: 'Prix conseillé', align: 'right' as const, mono: true,
            render: (r: { suggested?: number | null; unit_price: string }) => (r.suggested == null ? '—'
              : <span className={Math.abs(r.suggested - Number(r.unit_price)) > 0.005 ? 'app-warn' : undefined}>{euro(r.suggested)}</span>) }] : []),
          { key: 'valid_from', label: 'Depuis le', align: 'right' as const, mono: true, render: (r: { valid_from: string }) => new Date(r.valid_from).toLocaleDateString('fr-FR') },
        ]} />}

      {current === 'suppliers' && sheet.avg_cost !== undefined && <p className="app-muted">
        Coût d'achat réel (moyenne pondérée des réceptions) : {sheet.avg_cost === null ? 'pas encore de réception' : <strong className="app-mono">{euro(sheet.avg_cost, 3)}</strong>}</p>}
      {current === 'suppliers' && <Table density="compact" rowKey="vendor" rows={sheet.suppliers!}
        empty={<EmptyState icon="download" title="Aucun fournisseur" description="Ce produit n'a pas de fournisseur enregistré." />}
        columns={[
          { key: 'vendor_name', label: 'Fournisseur', primary: true, render: (r: NonNullable<Sheet['suppliers']>[number]) => <span className="app-row">{r.vendor_name}{r.is_default && <Badge tone="accent">Par défaut</Badge>}</span> },
          { key: 'vendor_ref', label: 'Réf. fournisseur', mono: true, render: (r: { vendor_ref: string | null }) => r.vendor_ref ?? '—' },
          { key: 'unit_price', label: 'Prix unitaire HT', align: 'right' as const, mono: true, render: (r: { unit_price: string }) => euro(r.unit_price, 3) },
          { key: 'moq', label: 'Minimum', align: 'right' as const, mono: true, render: (r: { moq: string | null }) => qty(r.moq) },
        ]} />}

      {current === 'stock' && <Table density="compact" rowKey={(r: { location: string; lot: string | null }) => `${r.location}/${r.lot ?? ''}`} rows={sheet.stock!}
        empty={<EmptyState icon="layout-grid" title="Pas de stock" description="Aucune quantité en stock pour ce produit." />}
        columns={[
          { key: 'location', label: 'Emplacement', primary: true, mono: true },
          { key: 'lot', label: 'Lot', mono: true, render: (r: { lot: string | null }) => r.lot ?? '—' },
          { key: 'qty', label: 'Quantité', align: 'right' as const, mono: true, render: (r: { qty: string }) => qty(r.qty) },
        ]} />}
    </div>
  );
}
