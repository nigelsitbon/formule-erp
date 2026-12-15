import React from 'react';
import { Alert, Button, Icon, Input, Select, Switch } from '../design-system/Formule.jsx';
import type { IconName } from '../design-system/Formule';
import { api } from '../api';
import { KINDS, KIND_BY_ID, type Kind } from '../kinds';
import { Panel } from './Panel';

interface Party { code: string; name: string; roles: string[] }
const n = (v: string) => Number(v.replace(',', '.')) || 0;
const looksLikeCode = (t: string) => /^[A-Z0-9][A-Z0-9._-]*$/i.test(t) && /\d/.test(t) && !/\s/.test(t);

// Créer un article en deux temps : d'abord ce que c'est (chaque type est expliqué), puis l'essentiel.
// Le code est proposé selon la codification de la marque ; on peut le remplacer.
export function ArticlePanel({ initialText, kinds, canPrice, onClose, onSaved }: {
  initialText?: string; kinds?: Kind[]; canPrice: boolean; onClose: () => void; onSaved: (a: { sku: string; name: string; kind: Kind }) => void;
}) {
  const allowed = KINDS.filter((k) => !kinds || kinds.includes(k.id));
  const [kind, setKind] = React.useState<Kind | null>(allowed.length === 1 ? allowed[0]!.id : null);
  const [sku, setSku] = React.useState(initialText && looksLikeCode(initialText) ? initialText.toUpperCase() : '');
  const [suggested, setSuggested] = React.useState('');
  // Texte tapé dans une recherche (souvent en majuscules) : remis en forme de phrase pour la désignation.
  const [name, setName] = React.useState(initialText && !looksLikeCode(initialText) ? initialText.charAt(0).toUpperCase() + initialText.slice(1).toLowerCase() : '');
  const [unit, setUnit] = React.useState('u');
  const [legacy, setLegacy] = React.useState('');
  const [lot, setLot] = React.useState(true);
  const [extra, setExtra] = React.useState({ range: '', volume: '', volumeUnit: 'ml', ean: '' });
  const [buy, setBuy] = React.useState({ on: false, vendor: '', source: 'quote', ref: '', date: '', until: '', price: '', moq: '' });
  const [breaks, setBreaks] = React.useState([{ minQty: '', unitPrice: '' }]);
  const [vendors, setVendors] = React.useState<Party[]>([]);
  const [newVendor, setNewVendor] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!kind) return;
    const k = KIND_BY_ID[kind];
    setUnit(k.unit); setLot(k.lot);
    setBuy((b) => ({ ...b, on: kind === 'raw_material' || kind === 'packaging' || kind === 'bulk' }));
    api<{ sku: string }>(`/products/next-code?kind=${kind}`).then((r) => setSuggested(r.sku)).catch(() => undefined);
  }, [kind]);
  React.useEffect(() => { if (canPrice) api<Party[]>('/parties').then((p) => setVendors(p.filter((x) => x.roles.includes('vendor')))).catch(() => undefined); }, [canPrice]);

  async function save() {
    if (!kind) return;
    setError(null);
    if (!name.trim()) { setError('Donnez une désignation à l\'article.'); return; }
    setBusy(true);
    try {
      let vendorCode = buy.vendor;
      if (buy.on && newVendor.trim()) {
        vendorCode = newVendor.trim().toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20);
        await api('/parties', { json: { code: vendorCode, name: newVendor.trim(), roles: ['vendor'] } });
      }
      const a = await api<{ sku: string; name: string; kind: Kind }>('/products', { json: {
        sku: sku.trim() || undefined, name: name.trim(), kind, unit, lotTracked: lot, legacyRef: legacy.trim() || undefined,
        ...(kind === 'finished' || kind === 'kit' ? { rangeName: extra.range || undefined, ean: extra.ean || undefined,
          volume: extra.volume ? n(extra.volume) : undefined, volumeUnit: extra.volume ? extra.volumeUnit : undefined } : {}),
      } });
      if (buy.on && canPrice && vendorCode && buy.price) {
        await api(`/products/${encodeURIComponent(a.sku)}/suppliers`, { json: {
          vendorCode, unitPrice: n(buy.price), moq: buy.moq ? n(buy.moq) : undefined, source: buy.source,
          sourceRef: buy.ref || undefined, quotedOn: buy.date || undefined, validUntil: buy.until || undefined,
          breaks: breaks.filter((b) => n(b.minQty) > 0 && b.unitPrice !== '').map((b) => ({ minQty: n(b.minQty), unitPrice: n(b.unitPrice) })),
        } });
      }
      onSaved(a);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const k = kind ? KIND_BY_ID[kind] : null;
  return (
    <Panel size="lg" onClose={onClose}
      title={k ? `Nouveau : ${k.label.toLowerCase()}` : 'Nouvel article'}
      description={k ? k.what : 'Qu\'est-ce que vous créez ? Le type règle le code, l\'unité et le suivi par lot. Vous pourrez tout changer ensuite.'}
      footer={k ? <>
        {allowed.length > 1 && <Button variant="ghost" icon="chevron-left" onClick={() => setKind(null)}>Changer de type</Button>}
        <Button onClick={onClose}>Annuler</Button>
        <Button variant="primary" disabled={busy} onClick={save}>Créer l'article</Button>
      </> : <Button onClick={onClose}>Annuler</Button>}>
      {!k && <div className="app-kinds" role="list">
        {allowed.map((t) => (
          <button key={t.id} type="button" role="listitem" className="app-kind" onClick={() => setKind(t.id)}>
            <span className="app-kind__icon"><Icon name={t.icon as IconName} size={20} /></span>
            <span className="app-kind__body">
              <span className="app-kind__title">{t.label} <span className="app-mono app-muted">{t.short}</span></span>
              <span className="app-kind__what">{t.what}</span>
              <span className="app-kind__ex">ex. {t.example}</span>
            </span>
          </button>
        ))}
      </div>}

      {k && <div className="app-stack">
        {error && <Alert tone="negative">{error}</Alert>}
        <Input label="Désignation" value={name} autoFocus placeholder={`ex. ${k.example}`}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value)} />
        <div className="app-formgrid app-formgrid--2">
          <Input label="Code" value={sku} placeholder={suggested} className="app-mono-input"
            hint={`${sku ? 'Code saisi à la main' : `Laissez vide : ${suggested} sera attribué`}. Il ne changera plus.`}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSku(e.target.value.toUpperCase())} />
          <Select label="Unité de gestion" value={unit} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setUnit(e.target.value)}
            hint={unit === 'u' ? 'Compté à la pièce' : 'Compté au poids ou au volume'}
            options={[{ value: 'u', label: 'Unité (pièce)' }, { value: 'kg', label: 'Kilogramme' }, { value: 'g', label: 'Gramme' }, { value: 'l', label: 'Litre' }, { value: 'ml', label: 'Millilitre' }]} />
        </div>
        <Input label="Ancienne référence (facultatif)" value={legacy} placeholder="ex. code dans votre ancien logiciel"
          hint="Gardée pour retrouver l'article par son ancien code et le reconnaître dans vos fichiers."
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setLegacy(e.target.value)} />
        <Switch label="Suivi par lot" checked={lot} onChange={() => setLot(!lot)}
          hint={lot ? 'Chaque entrée en stock porte un numéro de lot et une date : indispensable pour un rappel produit.' : 'Pas de numéro de lot : adapté aux articles sans risque sanitaire (étuis, cales).'} />

        {(kind === 'finished' || kind === 'kit') && <div className="app-formgrid app-formgrid--3">
          <Input label="Gamme" value={extra.range} placeholder="ex. Rituel hammam" onChange={(e: React.ChangeEvent<HTMLInputElement>) => setExtra({ ...extra, range: e.target.value })} />
          <div className="app-row app-nowrap">
            <Input label="Contenance" inputMode="decimal" value={extra.volume} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setExtra({ ...extra, volume: e.target.value })} />
            <Select label=" " aria-label="Unité de contenance" value={extra.volumeUnit} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setExtra({ ...extra, volumeUnit: e.target.value })}
              options={[{ value: 'ml', label: 'ml' }, { value: 'g', label: 'g' }]} />
          </div>
          <Input label="EAN" inputMode="numeric" value={extra.ean} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setExtra({ ...extra, ean: e.target.value })} />
        </div>}
        {k.bom && <Alert tone="info">Une fois créé, vous décrirez de quoi il est fait dans sa nomenclature{kind === 'kit' ? ' : les produits finis du coffret, l\'étui, la cale…' : '.'}</Alert>}

        {canPrice && <section className="app-stack app-subsection">
          <Switch label="Cet article s'achète chez un fournisseur" checked={buy.on} onChange={() => setBuy({ ...buy, on: !buy.on })}
            hint="Son prix d'achat entre dans le coût de revient des produits qui l'utilisent." />
          {buy.on && <>
            <div className="app-formgrid app-formgrid--2">
              {newVendor === '' ? <div className="app-row app-nowrap">
                <Select label="Fournisseur" value={buy.vendor} placeholder="Choisir" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setBuy({ ...buy, vendor: e.target.value })}
                  options={vendors.map((v) => ({ value: v.code, label: v.name }))} />
                <Button variant="ghost" icon="plus" onClick={() => setNewVendor(' ')}>Nouveau</Button>
              </div> : <Input label="Nouveau fournisseur" value={newVendor.trimStart()} autoFocus placeholder="Nom du fournisseur"
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewVendor(e.target.value || ' ')} />}
              <Select label="D'où vient le prix ?" value={buy.source} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setBuy({ ...buy, source: e.target.value })}
                hint={buy.source === 'quote' ? 'Recommandé : le devis fait foi et son expiration est surveillée.' : buy.source === 'invoice' ? 'Prix réellement payé sur une facture.' : 'À éviter : personne ne saura d\'où vient ce chiffre.'}
                options={[{ value: 'quote', label: 'Un devis fournisseur' }, { value: 'invoice', label: 'Une facture fournisseur' }, { value: 'manual', label: 'Saisi sans justificatif' }]} />
            </div>
            {buy.source !== 'manual' && <div className="app-formgrid app-formgrid--3">
              <Input label={buy.source === 'quote' ? 'N° du devis' : 'N° de facture'} value={buy.ref} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBuy({ ...buy, ref: e.target.value })} />
              <Input label="Date" type="date" value={buy.date} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBuy({ ...buy, date: e.target.value })} />
              {buy.source === 'quote' && <Input label="Valable jusqu'au" type="date" value={buy.until} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBuy({ ...buy, until: e.target.value })} />}
            </div>}
            <div className="app-formgrid app-formgrid--2">
              <Input label={`Prix HT par ${unit === 'u' ? 'unité' : unit} (€)`} inputMode="decimal" value={buy.price} hint="Le prix de base, pour les petites quantités"
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBuy({ ...buy, price: e.target.value })} />
              <Input label="Minimum de commande" inputMode="decimal" value={buy.moq} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBuy({ ...buy, moq: e.target.value })} />
            </div>
            <div className="app-breaks">
              <span className="fm-field__label">Prix dégressifs (facultatif)</span>
              <span className="app-muted app-small">Si le devis donne un meilleur prix à partir d'une quantité, ajoutez-le : le coût d'une série l'utilisera.</span>
              {breaks.map((b, i) => (
                <div className="app-row app-nowrap" key={i}>
                  <Input aria-label={`Palier ${i + 1} quantité`} inputMode="decimal" value={b.minQty} placeholder="À partir de, ex. 5 000"
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBreaks(breaks.map((x, j) => (j === i ? { ...x, minQty: e.target.value } : x)))} />
                  <Input aria-label={`Palier ${i + 1} prix`} inputMode="decimal" value={b.unitPrice} placeholder="Prix HT, ex. 0,36"
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBreaks(breaks.map((x, j) => (j === i ? { ...x, unitPrice: e.target.value } : x)))} />
                </div>
              ))}
              <div><Button variant="ghost" size="sm" icon="plus" onClick={() => setBreaks([...breaks, { minQty: '', unitPrice: '' }])}>Ajouter un palier</Button></div>
            </div>
          </>}
        </section>}
      </div>}
    </Panel>
  );
}
