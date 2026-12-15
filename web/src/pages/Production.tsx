import React from 'react';
import { Alert, Badge, Button, DataList, EmptyState, Input, PageHeader, Select, Table } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { api, euro, qty } from '../api';
import { go, type Me } from '../App';

// Fabrication : nomenclatures (une par produit fini et par façonnier), saisies à la main ou importées.
// Le coût se calcule en direct au prix fournisseur du palier atteint pour la série chiffrée.

interface BomRow { id: string; sku: string; product_name: string; name: string | null; version: number; subcontractor: string | null; subcontractor_name: string | null; line_count: number; unit_cost?: string; missing_prices?: string }
interface Product { sku: string; name: string; kind: 'finished' | 'component' | 'bulk' | 'service' }
interface Party { code: string; name: string; roles: string[] }
interface PreviewLine {
  sku: string; found: boolean; name?: string; kind?: string; vendor?: string | null; vendor_name?: string | null;
  source?: 'manual' | 'quote' | 'invoice' | null; source_ref?: string | null; quoted_on?: string | null; valid_until?: string | null;
  expired?: boolean | null; below_moq?: boolean; moq?: string | null; buy_qty?: number; has_breaks?: boolean; unit_price?: number | null; amount?: number;
}
interface Preview { lines: PreviewLine[]; missing_prices: number; expired_prices: number; components_cost?: number; processing_cost?: number; unit_cost?: number; batch_cost?: number }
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
  if (!l.found || !l.vendor) return <span className="app-warn">Aucun fournisseur</span>;
  const label = l.source === 'quote' ? `Devis ${l.source_ref ?? ''}`.trim() : l.source === 'invoice' ? `Facture ${l.source_ref ?? ''}`.trim() : 'Saisi';
  return (
    <span className="app-stack-tight">
      <span className="app-ellipsis">{l.vendor_name}</span>
      <span className="app-row">
        <Badge tone={l.expired ? 'negative' : l.source === 'manual' ? 'neutral' : 'positive'}>{l.expired ? `${label} expiré` : label}</Badge>
        {l.valid_until && !l.expired && <span className="app-muted app-small">jusqu'au {date(l.valid_until)}</span>}
      </span>
    </span>
  );
}

function BomForm({ me, fromId }: { me: Me; fromId?: string }) {
  const seeCosts = me.permissions.costs !== 'none';
  const seePrices = seeCosts || me.permissions.purchasing !== 'none';
  const canEdit = me.permissions.production === 'edit';
  const [products, setProducts] = React.useState<Product[]>([]);
  const [parties, setParties] = React.useState<Party[]>([]);
  const [product, setProduct] = React.useState('');
  const [sub, setSub] = React.useState('');
  const [name, setName] = React.useState('');
  const [processing, setProcessing] = React.useState('');
  const [outputQty, setOutputQty] = React.useState('1');
  const [batch, setBatch] = React.useState('5000');
  const [lines, setLines] = React.useState<Line[]>([emptyLine()]);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [version, setVersion] = React.useState<number | null>(null);
  const [creating, setCreating] = React.useState<{ kind: 'component' | 'finished' | 'subcontractor'; sku?: string } | null>(null);
  const [refresh, setRefresh] = React.useState(0);
  const refs = React.useRef<(HTMLInputElement | null)[]>([]);

  const loadProducts = () => api<Product[]>('/products').then(setProducts);
  const loadParties = () => api<Party[]>('/parties').then(setParties);
  React.useEffect(() => { void loadProducts(); void loadParties(); }, []);
  React.useEffect(() => {
    if (!fromId) return;
    api<{ sku: string; name: string | null; version: number; subcontractor: string | null; processing_cost?: string; output_qty: string;
      lines: { sku: string; qty: string; unit: string; scrapPct: string }[] }>(`/boms/${fromId}`).then((b) => {
      setProduct(b.sku); setSub(b.subcontractor ?? ''); setName(b.name ?? ''); setVersion(b.version);
      setProcessing(b.processing_cost ? String(Number(b.processing_cost)) : ''); setOutputQty(String(Number(b.output_qty)));
      setLines([...b.lines.map((l) => ({ sku: l.sku, qty: String(Number(l.qty)), unit: l.unit, scrap: Number(l.scrapPct) ? String(Number(l.scrapPct)) : '' })), emptyLine()]);
    }).catch((e) => setError(e.message));
  }, [fromId]);

  const filled = lines.filter((l) => l.sku.trim());
  // Chiffrage en direct, un instant après la dernière frappe.
  React.useEffect(() => {
    const t = setTimeout(() => {
      api<Preview>('/boms/preview', { json: { processingCost: n(processing), outputQty: n(outputQty) || 1, batchQty: n(batch) || 1,
        lines: filled.map((l) => ({ componentSku: l.sku.trim(), qty: n(l.qty), scrapPct: n(l.scrap) })) } })
        .then(setPreview).catch(() => undefined);
    }, 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(filled), processing, outputQty, batch, refresh]);

  const info = new Map((preview?.lines ?? []).map((l) => [l.sku, l]));
  const components = products.filter((p) => p.kind === 'component' || p.kind === 'bulk');
  const finished = products.filter((p) => p.kind === 'finished' || p.kind === 'bulk');
  const subs = parties.filter((p) => p.roles.includes('subcontractor'));

  function update(i: number, patch: Partial<Line>) {
    const next = lines.map((l, j) => (j === i ? { ...l, ...patch } : l));
    if (i === next.length - 1 && (next[i]!.sku || next[i]!.qty)) next.push(emptyLine());
    setLines(next);
  }
  const remove = (i: number) => setLines(lines.length > 1 ? lines.filter((_, j) => j !== i) : [emptyLine()]);

  async function save() {
    setError(null);
    if (!product) { setError('Choisissez le produit fini.'); return; }
    if (!filled.length) { setError('Ajoutez au moins un composant.'); return; }
    const unknown = filled.find((l) => info.get(l.sku.trim())?.found === false);
    if (unknown) { setError(`Référence inconnue : ${unknown.sku}. Créez le composant avant d'enregistrer.`); return; }
    const noQty = filled.find((l) => n(l.qty) <= 0);
    if (noQty) { setError(`Quantité manquante pour ${noQty.sku}`); return; }
    setBusy(true);
    try {
      await api('/boms', { json: { productSku: product, subcontractorCode: sub || undefined, name: name || undefined,
        processingCost: n(processing), outputQty: n(outputQty) || 1,
        lines: filled.map((l) => ({ componentSku: l.sku.trim(), qty: n(l.qty), unit: l.unit, scrapPct: n(l.scrap) })) } });
      go('fabrication');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const warnings = preview ? [
    preview.expired_prices > 0 && `${preview.expired_prices} prix vien${preview.expired_prices > 1 ? 'nent' : 't'} d'un devis expiré : redemandez un devis au fournisseur.`,
    preview.missing_prices > 0 && `${preview.missing_prices} composant${preview.missing_prices > 1 ? 's' : ''} sans prix fournisseur : le coût est sous-estimé.`,
    preview.lines.some((l) => l.below_moq) && 'Pour cette série, certains achats sont sous le minimum de commande du fournisseur.',
  ].filter(Boolean) as string[] : [];

  return (
    <div className="app-page">
      <div className="app-back"><Button variant="ghost" size="sm" icon="chevron-left" onClick={() => go('fabrication')}>Fabrication</Button></div>
      <PageHeader title={version ? `Nouvelle version de la nomenclature ${product}` : 'Nouvelle nomenclature'}
        description={version ? `Repart de la version ${version}. L'enregistrement crée la version ${version + 1} et archive l'ancienne.`
          : 'Choisissez le produit fini et le façonnier, puis les composants : référence, quantité, Entrée pour la ligne suivante.'} />
      {error && <Alert tone="negative">{error}</Alert>}

      <div className="app-formgrid">
        <div className="app-row app-nowrap">
          <Select label="Produit fini" value={product} placeholder="Choisir le produit" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setProduct(e.target.value)}
            options={finished.map((p) => ({ value: p.sku, label: `${p.name} (${p.sku})` }))} />
          {canEdit && <Button variant="ghost" icon="plus" onClick={() => setCreating({ kind: 'finished' })}>Produit</Button>}
        </div>
        <div className="app-row app-nowrap">
          <Select label="Façonnier" value={sub} placeholder="Aucun (fait en interne)" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSub(e.target.value)}
            options={[{ value: '', label: 'Aucun (fait en interne)' }, ...subs.map((p) => ({ value: p.code, label: p.name }))]} />
          {canEdit && <Button variant="ghost" icon="plus" onClick={() => setCreating({ kind: 'subcontractor' })}>Façonnier</Button>}
        </div>
        <Input label="Nom (facultatif)" value={name} placeholder="ex. Coffret Noël" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)} />
      </div>
      <div className="app-formgrid app-formgrid--3">
        {seeCosts && <Input label="Façon par unité (€ HT)" inputMode="decimal" value={processing} placeholder="0,00"
          hint="Prix de main-d'œuvre du façonnier" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setProcessing(e.target.value)} />}
        <Input label="Quantité produite" inputMode="decimal" value={outputQty}
          hint="Les quantités des composants valent pour cette quantité" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setOutputQty(e.target.value)} />
        {seePrices && <Input label="Chiffrer pour une série de" inputMode="decimal" value={batch}
          hint="Le prix suit le palier du devis atteint pour cette série" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBatch(e.target.value)} />}
      </div>

      <datalist id="components">{components.map((c) => <option key={c.sku} value={c.sku}>{c.name}</option>)}</datalist>
      <div className={`app-entry app-entry--bom${seePrices ? '' : ' is-noprice'}`} role="table" aria-label="Composants">
        <div className="app-entry__head" role="row">
          <span>Référence</span><span>Désignation</span><span className="is-right">Quantité</span><span>Unité</span><span className="is-right">Perte %</span>
          {seePrices && <><span>Fournisseur et source</span><span className="is-right">Prix unitaire</span><span className="is-right">Par produit</span></>}<span />
        </div>
        {lines.map((l, i) => {
          const p = info.get(l.sku.trim());
          return (
            <div className="app-entry__row" role="row" key={i}>
              <input className="app-cell app-mono" list="components" value={l.sku} aria-label={`Référence ligne ${i + 1}`} placeholder={i === lines.length - 1 ? 'Ajouter…' : ''}
                ref={(el) => { refs.current[i * 2] = el; }}
                onChange={(e) => update(i, { sku: e.target.value.toUpperCase() })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); refs.current[i * 2 + 1]?.focus(); } }} />
              <span>{p?.found === false
                ? <span className="app-row"><span className="app-warn">Inconnu</span>{canEdit && <Button size="sm" variant="ghost" icon="plus" onClick={() => setCreating({ kind: 'component', sku: l.sku.trim() })}>Créer</Button>}</span>
                : <span className="app-ellipsis">{p?.name ?? ''}</span>}</span>
              <input className="app-cell is-right app-mono" inputMode="decimal" value={l.qty} aria-label={`Quantité ligne ${i + 1}`}
                ref={(el) => { refs.current[i * 2 + 1] = el; }}
                onChange={(e) => update(i, { qty: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setTimeout(() => refs.current[(i + 1) * 2]?.focus()); } }} />
              {!l.sku ? <span /> : <select className="app-cell" value={l.unit} aria-label={`Unité ligne ${i + 1}`} onChange={(e) => update(i, { unit: e.target.value })}>
                {['u', 'g', 'kg', 'ml', 'l'].map((u) => <option key={u} value={u}>{u}</option>)}
              </select>}
              {!l.sku ? <span /> : <input className="app-cell is-right app-mono" inputMode="decimal" value={l.scrap} aria-label={`Perte ligne ${i + 1}`} placeholder="0"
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
          { label: 'Composants', value: euro(preview.components_cost, 4), mono: true },
          { label: 'Façon', value: euro(preview.processing_cost, 4), mono: true },
          { label: 'Coût de revient unitaire', value: euro(preview.unit_cost, 4), mono: true },
          { label: `Série de ${qty(n(batch))}`, value: euro(preview.batch_cost), mono: true },
        ]} />
      </div>}
      {canEdit && <div className="app-actions">
        <Button onClick={() => go('fabrication')}>Annuler</Button>
        <Button variant="primary" disabled={busy} onClick={save}>Enregistrer la nomenclature</Button>
      </div>}

      {creating?.kind === 'subcontractor' && <PartyForm onClose={() => setCreating(null)}
        onSaved={(code) => { setCreating(null); void loadParties().then(() => setSub(code)); }} />}
      {creating && creating.kind !== 'subcontractor' && <ProductForm kind={creating.kind} sku={creating.sku} vendors={parties.filter((p) => p.roles.includes('vendor'))}
        canPrice={me.permissions.purchasing === 'edit'} onClose={() => setCreating(null)}
        onSaved={(sku) => {
          setCreating(null);
          void loadProducts(); void loadParties();
          if (creating.kind === 'finished') setProduct(sku); else setRefresh((r) => r + 1);   // relance le chiffrage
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

// Création d'un produit sur place. Pour un composant, on saisit aussi d'où vient son prix :
// un devis fournisseur (numéro, date, validité, paliers) plutôt qu'un chiffre isolé.
function ProductForm({ kind, sku, vendors, canPrice, onClose, onSaved }: {
  kind: 'component' | 'finished'; sku?: string; vendors: Party[]; canPrice: boolean; onClose: () => void; onSaved: (sku: string) => void;
}) {
  const [error, setError] = React.useState<string | null>(null);
  const [source, setSource] = React.useState('quote');
  const [vendor, setVendor] = React.useState('');
  const [newVendor, setNewVendor] = React.useState(false);
  const [vendorList, setVendorList] = React.useState(vendors);
  const [breaks, setBreaks] = React.useState([{ minQty: '', unitPrice: '' }, { minQty: '', unitPrice: '' }]);
  const isComponent = kind === 'component';

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const code = f.sku!.trim().toUpperCase();
    try {
      await api('/products', { json: { sku: code, name: f.name, kind: isComponent ? f.kind : 'finished' } });
      if (isComponent && canPrice && vendor && f.price) {
        await api(`/products/${encodeURIComponent(code)}/suppliers`, { json: {
          vendorCode: vendor, vendorRef: f.vendorRef || undefined, unitPrice: n(f.price), moq: f.moq ? n(f.moq) : undefined,
          source, sourceRef: f.sourceRef || undefined, quotedOn: f.quotedOn || undefined, validUntil: f.validUntil || undefined,
          breaks: breaks.filter((b) => n(b.minQty) > 0 && b.unitPrice !== '').map((b) => ({ minQty: n(b.minQty), unitPrice: n(b.unitPrice) })),
        } });
      }
      onSaved(code);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <Panel size="lg" title={isComponent ? 'Nouveau composant' : 'Nouveau produit fini'} onClose={onClose}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form="product-form">Créer</Button></>}>
      <form id="product-form" className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <div className="app-formgrid app-formgrid--3">
          <Input name="sku" label="Référence" required defaultValue={sku} />
          <Input name="name" label="Désignation" required />
          {isComponent && <Select name="kind" label="Nature" defaultValue="component"
            options={[{ value: 'component', label: 'Composant (pot, étui, étiquette…)' }, { value: 'bulk', label: 'Vrac (formule)' }]} />}
        </div>
        {isComponent && canPrice && <>
          <h3 className="fm-text-label">Prix d'achat</h3>
          <div className="app-formgrid app-formgrid--3">
            <div className="app-row app-nowrap app-span2">
              <Select label="Fournisseur" value={vendor} placeholder="Choisir" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setVendor(e.target.value)}
                options={vendorList.map((v) => ({ value: v.code, label: v.name }))} />
              <Button variant="ghost" icon="plus" onClick={() => setNewVendor(true)}>Fournisseur</Button>
            </div>
            <Select label="Source du prix" value={source} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSource(e.target.value)}
              options={[{ value: 'quote', label: 'Devis fournisseur' }, { value: 'invoice', label: 'Facture fournisseur' }, { value: 'manual', label: 'Saisi sans justificatif' }]} />
          </div>
          {source !== 'manual' && <div className="app-formgrid app-formgrid--3">
            <Input name="sourceRef" label={source === 'quote' ? 'N° du devis' : 'N° de facture'} />
            <Input name="quotedOn" type="date" label="Date" />
            {source === 'quote' && <Input name="validUntil" type="date" label="Valable jusqu'au" hint="Une alerte s'affiche à l'expiration" />}
          </div>}
          <div className="app-formgrid app-formgrid--3">
            <Input name="price" label="Prix unitaire HT (€)" inputMode="decimal" hint="Prix de base, sous le premier palier" />
            <Input name="moq" label="Minimum de commande" inputMode="decimal" />
            <Input name="vendorRef" label="Réf. chez le fournisseur" />
          </div>
          <div className="app-breaks">
            <span className="fm-text-label">Paliers de quantité (facultatif)</span>
            {breaks.map((b, i) => (
              <div className="app-row app-nowrap" key={i}>
                <Input label={i ? undefined : 'À partir de'} aria-label={`Palier ${i + 1} quantité`} inputMode="decimal" value={b.minQty} placeholder="5 000"
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBreaks(breaks.map((x, j) => (j === i ? { ...x, minQty: e.target.value } : x)))} />
                <Input label={i ? undefined : 'Prix unitaire HT (€)'} aria-label={`Palier ${i + 1} prix`} inputMode="decimal" value={b.unitPrice} placeholder="0,36"
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBreaks(breaks.map((x, j) => (j === i ? { ...x, unitPrice: e.target.value } : x)))} />
              </div>
            ))}
            <div><Button variant="ghost" size="sm" icon="plus" onClick={() => setBreaks([...breaks, { minQty: '', unitPrice: '' }])}>Ajouter un palier</Button></div>
          </div>
        </>}
      </form>
      {newVendor && <PartyForm role="vendor" onClose={() => setNewVendor(false)}
        onSaved={(code) => { setNewVendor(false); api<Party[]>('/parties').then((p) => { setVendorList(p.filter((x) => x.roles.includes('vendor'))); setVendor(code); }); }} />}
    </Panel>
  );
}
