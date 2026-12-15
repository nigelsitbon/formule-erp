import React from 'react';
import { Alert, Badge, Button, DataList, EmptyState, Input, PageHeader, Select, Table } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { ArticlePanel } from '../components/ArticlePanel';
import { ArticlePicker } from '../components/ArticlePicker';
import { kindLabel, kindTone } from '../kinds';
import { api, euro, qty } from '../api';
import { go, type Me } from '../App';

// Fabrication : nomenclatures (une par produit fini et par façonnier), saisies à la main ou importées.
// Le coût se calcule en direct au prix fournisseur du palier atteint pour la série chiffrée.

interface BomRow { id: string; sku: string; product_name: string; name: string | null; version: number; subcontractor: string | null; subcontractor_name: string | null; line_count: number; unit_cost?: string; missing_prices?: string }
interface Party { code: string; name: string; roles: string[] }
interface PreviewLine {
  sku: string; found: boolean; name?: string; kind?: string; vendor?: string | null; vendor_name?: string | null;
  source?: 'manual' | 'quote' | 'invoice' | 'bom' | null; source_ref?: string | null; quoted_on?: string | null; valid_until?: string | null;
  expired?: boolean | null; expiring_soon?: boolean; missing_inside?: number; unit?: string; below_moq?: boolean; moq?: string | null; buy_qty?: number; has_breaks?: boolean; unit_price?: number | null; amount?: number;
}
interface Preview { cycle?: string; lines: PreviewLine[]; missing_prices: number; expired_prices: number; components_cost?: number; processing_cost?: number; unit_cost?: number; batch_cost?: number }
interface Line { sku: string; qty: string; unit: string; scrap: string }
const emptyLine = (): Line => ({ sku: '', qty: '', unit: 'u', scrap: '' });
const n = (v: string) => Number(v.replace(',', '.')) || 0;
const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString('fr-FR') : '');

export function Production({ me, route }: { me: Me; route: string[] }) {
  if (route[1] === 'nouvelle') return <BomForm me={me} />;
  if (route[1]) return <BomForm me={me} fromId={route[1]} />;
  return <BomList me={me} />;
}

function BomList({ me }: { me: Me }) {
  const [rows, setRows] = React.useState<BomRow[] | null>(null);
  React.useEffect(() => { api<BomRow[]>('/boms').then(setRows); }, []);
  const canEdit = me.permissions.production === 'edit';
  const seeCosts = me.permissions.costs !== 'none';
  const create = canEdit ? <Button variant="primary" icon="plus" onClick={() => go('fabrication/nouvelle')}>Nouvelle nomenclature</Button> : undefined;
  return (
    <div className="app-page">
      <PageHeader title="Fabrication" description="Nomenclatures par produit fini et par façonnier." actions={create} />
      <Table density="compact" rowKey="id" rows={rows ?? []} loading={!rows}
        empty={<EmptyState icon="flask-conical" title="Aucune nomenclature"
          description="Une nomenclature liste les composants d'un produit fini chez un façonnier. Créez-la ici ou importez votre fichier Excel."
          action={create} />}
        columns={[
          { key: 'sku', label: 'Produit', mono: true, render: (b: BomRow) => <a className="app-rowlink" href={`#/fabrication/${b.id}`}>{b.sku}</a> },
          { key: 'product_name', label: 'Désignation', primary: true },
          { key: 'subcontractor_name', label: 'Façonnier', render: (b: BomRow) => b.subcontractor_name ?? '—' },
          { key: 'version', label: 'Version', align: 'right' as const, mono: true },
          { key: 'line_count', label: 'Composants', align: 'right' as const, mono: true },
          ...(seeCosts ? [{ key: 'unit_cost', label: 'Coût unitaire', align: 'right' as const, mono: true,
            render: (b: BomRow) => <span className="app-row app-nowrap-end">{euro(b.unit_cost, 4)}{Number(b.missing_prices) > 0 && <Badge tone="warning">prix manquant</Badge>}</span> }] : []),
        ]} />
    </div>
  );
}

function SourceBadge({ l }: { l: PreviewLine }) {
  if (l.source === 'bom') return (
    <span className="app-stack-tight">
      <span className="app-ellipsis">{l.vendor_name}</span>
      <span className="app-row"><Badge tone="accent">Sa nomenclature</Badge>
        {l.missing_inside ? <span className="app-warn app-small">{l.missing_inside} prix manquant{l.missing_inside > 1 ? 's' : ''}</span> : null}</span>
    </span>
  );
  if (!l.found || !l.vendor) return <span className="app-warn">Aucun fournisseur</span>;
  const label = l.source === 'quote' ? `Devis ${l.source_ref ?? ''}`.trim() : l.source === 'invoice' ? `Facture ${l.source_ref ?? ''}`.trim() : 'Saisi';
  return (
    <span className="app-stack-tight">
      <span className="app-ellipsis">{l.vendor_name}</span>
      <span className="app-row">
        <Badge tone={l.expired ? 'negative' : l.expiring_soon ? 'warning' : l.source === 'manual' ? 'neutral' : 'positive'}>{l.expired ? `${label} expiré` : label}</Badge>
        {l.valid_until && !l.expired && <span className={`app-small ${l.expiring_soon ? 'app-warn' : 'app-muted'}`}>jusqu'au {date(l.valid_until)}</span>}
      </span>
    </span>
  );
}

const TIP_KEY = 'formule.tip.bom';

function BomForm({ me, fromId }: { me: Me; fromId?: string }) {
  const seeCosts = me.permissions.costs !== 'none';
  const seePrices = seeCosts || me.permissions.purchasing !== 'none';
  const canEdit = me.permissions.production === 'edit';
  const canPrice = me.permissions.purchasing === 'edit';
  const [parties, setParties] = React.useState<Party[]>([]);
  const [product, setProduct] = React.useState<{ sku: string; name: string; kind: string } | null>(null);
  const [productText, setProductText] = React.useState('');
  const [sub, setSub] = React.useState('');
  const [name, setName] = React.useState('');
  const [processing, setProcessing] = React.useState('');
  const [outputQty, setOutputQty] = React.useState('1');
  const [batch, setBatch] = React.useState('');
  const [lines, setLines] = React.useState<Line[]>([emptyLine()]);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [version, setVersion] = React.useState<number | null>(null);
  const [creating, setCreating] = React.useState<{ what: 'product' | 'line' | 'subcontractor'; text?: string; line?: number } | null>(null);
  const [refresh, setRefresh] = React.useState(0);
  const [tip, setTip] = React.useState(() => !localStorage.getItem(TIP_KEY));
  const refs = React.useRef<(HTMLInputElement | null)[]>([]);

  const loadParties = () => api<Party[]>('/parties').then(setParties);
  React.useEffect(() => {
    void loadParties();
    if (seeCosts) api<{ costing?: { defaultBatch: number } }>('/settings/brand').then((s) => setBatch((b) => b || String(s.costing?.defaultBatch ?? 5000)));
    else setBatch('5000');
  }, []);
  React.useEffect(() => {
    if (!fromId) return;
    api<{ sku: string; product_name?: string; name: string | null; version: number; subcontractor: string | null; processing_cost?: string; output_qty: string;
      lines: { sku: string; qty: string; unit: string; scrapPct: string }[] }>(`/boms/${fromId}`).then((b) => {
      setProduct({ sku: b.sku, name: b.sku, kind: 'finished' }); setProductText(b.sku);
      setSub(b.subcontractor ?? ''); setName(b.name ?? ''); setVersion(b.version);
      setProcessing(b.processing_cost ? String(Number(b.processing_cost)) : ''); setOutputQty(String(Number(b.output_qty)));
      setLines([...b.lines.map((l) => ({ sku: l.sku, qty: String(Number(l.qty)), unit: l.unit, scrap: Number(l.scrapPct) ? String(Number(l.scrapPct)) : '' })), emptyLine()]);
    }).catch((e) => setError(e.message));
  }, [fromId]);

  const filled = lines.filter((l) => l.sku.trim());
  // Chiffrage en direct, un instant après la dernière frappe.
  React.useEffect(() => {
    const t = setTimeout(() => {
      api<Preview>('/boms/preview', { json: { productSku: product?.sku, processingCost: n(processing), outputQty: n(outputQty) || 1, batchQty: n(batch) || 1,
        lines: filled.map((l) => ({ componentSku: l.sku.trim(), qty: n(l.qty), scrapPct: n(l.scrap) })) } })
        .then(setPreview).catch(() => undefined);
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(filled), product?.sku, processing, outputQty, batch, refresh]);

  const info = new Map((preview?.lines ?? []).map((l) => [l.sku, l]));
  const subs = parties.filter((p) => p.roles.includes('subcontractor'));
  const isKit = product?.kind === 'kit';

  function update(i: number, patch: Partial<Line>) {
    const next = lines.map((l, j) => (j === i ? { ...l, ...patch } : l));
    if (i === next.length - 1 && (next[i]!.sku || next[i]!.qty)) next.push(emptyLine());
    setLines(next);
  }
  const remove = (i: number) => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : [emptyLine()]);
  const pickLine = (i: number, sku: string, unit?: string) => {
    update(i, { sku, ...(unit ? { unit } : {}) });
    setTimeout(() => refs.current[i * 2 + 1]?.focus());
  };

  async function save() {
    setError(null);
    if (!product) { setError('Choisissez le produit à fabriquer.'); return; }
    if (!filled.length) { setError('Ajoutez au moins un composant.'); return; }
    if (preview?.cycle) { setError(`${product.sku} ne peut pas contenir ${preview.cycle}, qui le contient déjà.`); return; }
    const unknown = filled.find((l) => info.get(l.sku.trim())?.found === false);
    if (unknown) { setError(`Référence inconnue : ${unknown.sku}. Créez l'article avant d'enregistrer.`); return; }
    const noQty = filled.find((l) => n(l.qty) <= 0);
    if (noQty) { setError(`Quantité manquante pour ${noQty.sku}`); return; }
    setBusy(true);
    try {
      await api('/boms', { json: { productSku: product.sku, subcontractorCode: sub || undefined, name: name || undefined,
        processingCost: n(processing), outputQty: n(outputQty) || 1,
        lines: filled.map((l) => ({ componentSku: l.sku.trim(), qty: n(l.qty), unit: l.unit, scrapPct: n(l.scrap) })) } });
      go('fabrication');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const warnings = preview ? [
    preview.expired_prices > 0 && `${preview.expired_prices} prix vien${preview.expired_prices > 1 ? 'nent' : 't'} d'un devis expiré : redemandez un devis au fournisseur.`,
    preview.missing_prices > 0 && `${preview.missing_prices} article${preview.missing_prices > 1 ? 's' : ''} sans prix (ici ou plus bas dans les nomenclatures) : le coût est sous-estimé.`,
    preview.lines.some((l) => l.below_moq) && 'Pour cette série, certains achats sont sous le minimum de commande du fournisseur.',
  ].filter(Boolean) as string[] : [];

  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('fabrication')}>Fabrication</Button></div>
      <PageHeader title={version ? `Nouvelle version de la nomenclature ${product?.sku ?? ''}` : 'Nouvelle nomenclature'}
        description={version ? `Repart de la version ${version}. L'enregistrement crée la version ${version + 1} et archive l'ancienne.`
          : 'De quoi est fait le produit, et combien il coûte.'} />
      {tip && !version && <Alert tone="info" title="Comment ça marche" onClose={() => { localStorage.setItem(TIP_KEY, '1'); setTip(false); }}>
        <ol className="app-steps">
          <li><strong>Le produit</strong> : un produit fini, un coffret ou un vrac. Un coffret contient d'autres produits finis : leur coût est repris tout seul.</li>
          <li><strong>Le façonnier</strong> : le même produit peut avoir une nomenclature par façonnier, chacune avec son prix de façon.</li>
          <li><strong>Les composants</strong> : tapez un bout de code ou de nom, Entrée, la quantité, Entrée. Un article qui n'existe pas se crée sans quitter l'écran.</li>
          <li><strong>Le coût</strong> se calcule en direct, au prix du devis fournisseur pour la série indiquée.</li>
        </ol>
      </Alert>}
      {error && <Alert tone="negative">{error}</Alert>}
      {preview?.cycle && <Alert tone="negative">{`${preview.cycle} contient déjà ${product?.sku} : un article ne peut pas se contenir lui-même.`}</Alert>}

      <div className="app-formgrid">
        <div className="app-row app-nowrap">
          <ArticlePicker label="Produit à fabriquer" value={productText} placeholder="Code ou nom d'un produit fini, coffret ou vrac" kinds={['finished', 'kit', 'bulk']}
            onChange={(v) => { setProductText(v); if (product && v !== product.sku) setProduct(null); }}
            onPick={(h) => { setProduct(h); setProductText(h.sku); }}
            onCreate={canEdit ? (text) => setCreating({ what: 'product', text }) : undefined} />
          {product && <Badge tone={kindTone(product.kind)}>{kindLabel(product.kind)}</Badge>}
        </div>
        <div className="app-row app-nowrap">
          <Select label="Façonnier" value={sub} placeholder="En interne" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSub(e.target.value)}
            options={[{ value: '', label: 'En interne' }, ...subs.map((p) => ({ value: p.code, label: p.name }))]} />
          {canEdit && <Button variant="ghost" icon="plus" onClick={() => setCreating({ what: 'subcontractor' })}>Façonnier</Button>}
        </div>
        <Input label="Nom (facultatif)" value={name} placeholder="ex. Version Noël" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)} />
      </div>
      <div className="app-formgrid app-formgrid--3">
        {seeCosts && <Input label={isKit ? 'Mise en coffret par unité (€ HT)' : 'Façon par unité (€ HT)'} inputMode="decimal" value={processing} placeholder="0,00"
          hint="Ce que le façonnier facture pour fabriquer une unité" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setProcessing(e.target.value)} />}
        <Input label="Quantité produite" inputMode="decimal" value={outputQty}
          hint="Les quantités ci-dessous donnent cette quantité de produit (souvent 1)" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setOutputQty(e.target.value)} />
        {seePrices && <Input label="Chiffrer pour une série de" inputMode="decimal" value={batch}
          hint="Plus la série est grande, plus les prix dégressifs des devis s'appliquent" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBatch(e.target.value)} />}
      </div>

      <div className={`app-entry app-entry--bom${seePrices ? '' : ' is-noprice'}`} role="table" aria-label="Composants">
        <div className="app-entry__head" role="row">
          <span>Référence</span><span>Désignation</span><span className="is-right">Quantité</span><span>Unité</span><span className="is-right">Perte %</span>
          {seePrices && <><span>Fournisseur et source</span><span className="is-right">Prix unitaire</span><span className="is-right">Par produit</span></>}<span />
        </div>
        {lines.map((l, i) => {
          const p = info.get(l.sku.trim());
          return (
            <div className="app-entry__row" role="row" key={i}>
              <ArticlePicker value={l.sku} ariaLabel={`Référence ligne ${i + 1}`} placeholder={i === lines.length - 1 ? 'Ajouter un composant…' : ''}
                inputRef={(el) => { refs.current[i * 2] = el; }}
                onChange={(v) => update(i, { sku: v.toUpperCase() })}
                onPick={(h) => pickLine(i, h.sku, h.unit)}
                onEnter={() => refs.current[i * 2 + 1]?.focus()}
                onCreate={canEdit ? (text) => setCreating({ what: 'line', text, line: i }) : undefined} />
              <span>{p?.found === false
                ? <span className="app-row"><span className="app-warn">Inconnu</span>{canEdit && <Button size="sm" variant="ghost" icon="plus" onClick={() => setCreating({ what: 'line', text: l.sku.trim(), line: i })}>Créer</Button>}</span>
                : <span className="app-stack-tight"><span className="app-ellipsis">{p?.name ?? ''}</span>{p?.kind && p.kind !== 'packaging' && <span className="app-small app-muted">{kindLabel(p.kind)}</span>}</span>}</span>
              <input className="app-cell is-right app-mono" inputMode="decimal" value={l.qty} aria-label={`Quantité ligne ${i + 1}`}
                ref={(el) => { refs.current[i * 2 + 1] = el; }}
                onChange={(e) => update(i, { qty: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setTimeout(() => refs.current[(i + 1) * 2]?.focus()); } }} />
              {!l.sku ? <span /> : <select className="app-cell" value={l.unit} aria-label={`Unité ligne ${i + 1}`} onChange={(e) => update(i, { unit: e.target.value })}>
                {['u', 'g', 'kg', 'ml', 'l'].map((u) => <option key={u} value={u}>{u}</option>)}
              </select>}
              {!l.sku ? <span /> : <input className="app-cell is-right app-mono" inputMode="decimal" value={l.scrap} aria-label={`Perte ligne ${i + 1}`} placeholder="0"
                title="Part perdue en fabrication (casse, reste en cuve). 3 % de perte = on achète 1,03 pour 1 utile."
                onChange={(e) => update(i, { scrap: e.target.value })} />}
              {seePrices && <>
                <span>{p?.found ? <SourceBadge l={p} /> : ''}</span>
                <span className={`is-right app-mono ${p?.below_moq ? 'app-warn' : ''}`} title={p?.below_moq ? `Achat de ${qty(p.buy_qty)} sous le minimum de ${qty(p.moq)}` : undefined}>
                  {p?.found ? (p.unit_price == null ? <span className="app-warn">sans prix</span> : euro(p.unit_price, 4)) : ''}</span>
                <span className="is-right app-mono">{p?.found && p.unit_price != null && n(l.qty) ? euro(p.amount, 4) : ''}</span>
              </>}
              <span>{l.sku && <button type="button" className="app-iconbtn" aria-label={`Supprimer la ligne ${i + 1}`} onClick={() => remove(i)}>×</button>}</span>
            </div>
          );
        })}
      </div>
      {warnings.map((w) => <Alert key={w} tone="warning">{w}</Alert>)}

      {seeCosts && preview?.unit_cost !== undefined && <div className="app-totals">
        <DataList items={[
          { label: isKit ? 'Contenu du coffret' : 'Composants', value: euro(preview.components_cost, 4), mono: true },
          { label: isKit ? 'Mise en coffret' : 'Façon', value: euro(preview.processing_cost, 4), mono: true },
          { label: 'Coût de revient unitaire', value: euro(preview.unit_cost, 4), mono: true },
          { label: `Série de ${qty(n(batch))}`, value: euro(preview.batch_cost), mono: true },
        ]} />
      </div>}
      {canEdit && <div className="app-actions">
        <Button onClick={() => go('fabrication')}>Annuler</Button>
        <Button variant="primary" disabled={busy} onClick={save}>Enregistrer la nomenclature</Button>
      </div>}

      {creating?.what === 'subcontractor' && <PartyForm onClose={() => setCreating(null)}
        onSaved={(code) => { setCreating(null); void loadParties().then(() => setSub(code)); }} />}
      {creating && creating.what !== 'subcontractor' && <ArticlePanel initialText={creating.text} canPrice={canPrice}
        kinds={creating.what === 'product' ? ['finished', 'kit', 'bulk'] : undefined}
        onClose={() => setCreating(null)}
        onSaved={(a) => {
          const c = creating;
          setCreating(null);
          if (c.what === 'product') { setProduct(a); setProductText(a.sku); }
          else { pickLine(c.line!, a.sku); setRefresh((r) => r + 1); }
        }} />}
    </div>
  );
}

function PartyForm({ onClose, onSaved, role = 'subcontractor' }: { onClose: () => void; onSaved: (code: string) => void; role?: string }) {
  const [error, setError] = React.useState<string | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    try {
      const code = f.code!.trim().toUpperCase();
      await api('/parties', { json: { code, name: f.name, roles: [role] } });
      onSaved(code);
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <Panel title={role === 'vendor' ? 'Nouveau fournisseur' : 'Nouveau façonnier'} onClose={onClose}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="party-form">Créer</Button></>}>
      <form id="party-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input name="name" label="Nom" required />
        <Input name="code" label="Code" required hint="Court et unique, par exemple EUCP" />
      </form>
    </Panel>
  );
}
