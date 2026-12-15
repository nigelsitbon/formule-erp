import React from 'react';
import { Alert, Badge, Button, EmptyState, Input, RadioGroup, Select, Switch, Table, Tag, Textarea } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { ArticlePicker } from '../components/ArticlePicker';
import { api, ApiError, euro } from '../api';
import { KINDS } from '../kinds';

// Paramètres > Gratuités : chaque marque écrit ses offres (6+1, 12+2 sur une gamme, testeur offert…).
// Chaque option dit ce qu'elle change, et une phrase résume l'offre telle que le client la comprendra.

export interface FreeRule {
  id: string; name: string; description: string | null; active: boolean; buy_qty: number; free_qty: number;
  counting: 'per_article' | 'combined'; reward: 'same' | 'cheapest' | 'product'; reward_product: string | null; reward_product_name: string | null;
  repeat: boolean; max_free: number | null; min_order_amount: number | null; countries: string[]; ranges: string[]; kinds: string[];
  stack_with_rules: boolean; stack_with_discount: boolean; priority: number; valid_from: string | null; valid_to: string | null;
  channels: string[]; customers: string[]; products: { sku: string; name: string }[]; exclude_products: { sku: string; name: string }[];
  allow_round_up: boolean; orders: number;
}
type Form = Omit<FreeRule, 'id' | 'orders'>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
const frDate = (d: string) => new Date(d).toLocaleDateString('fr-FR');

const EMPTY: Form = {
  name: '', description: null, active: true, buy_qty: 6, free_qty: 1, counting: 'per_article', reward: 'same', reward_product: null, reward_product_name: null,
  repeat: true, max_free: null, min_order_amount: null, countries: [], ranges: [], kinds: [], stack_with_rules: false, stack_with_discount: true,
  priority: 100, valid_from: null, valid_to: null, channels: [], customers: [], products: [], exclude_products: [], allow_round_up: true,
};

// Modèles pour démarrer : les offres les plus courantes en cosmétique B2B.
const MODELS: { label: string; hint: string; form: Partial<Form> }[] = [
  { label: '6 achetés, 1 offert', hint: 'Par article, à chaque tranche', form: { name: '6+1', buy_qty: 6, free_qty: 1, counting: 'per_article', reward: 'same' } },
  { label: '12 d\'une gamme, 2 offerts', hint: 'Panachage, les moins chers offerts', form: { name: '12+2 gamme', buy_qty: 12, free_qty: 2, counting: 'combined', reward: 'cheapest' } },
  { label: 'Testeurs offerts', hint: 'Un article cadeau dès un seuil', form: { name: 'Testeurs offerts', buy_qty: 24, free_qty: 3, counting: 'combined', reward: 'product', repeat: false } },
];

// Phrase qui résume l'offre, avec un exemple chiffré.
export function ruleSentence(f: Form) {
  const what = f.counting === 'per_article' ? 'du même article' : 'parmi les articles concernés, panachés';
  const gift = f.reward === 'product' ? `${plural(f.free_qty, 'unité')} de ${f.reward_product_name ?? f.reward_product ?? 'l\'article cadeau'}`
    : f.reward === 'cheapest' && f.counting === 'combined' ? `${plural(f.free_qty, 'offert')}, les moins chers du panier` : plural(f.free_qty, 'offert');
  const head = `Pour ${f.buy_qty} achetés ${what}, ${gift}`;
  const n = f.buy_qty * 2 + Math.max(1, Math.floor(f.buy_qty / 3));
  const got = Math.min(f.repeat ? Math.floor(n / f.buy_qty) * f.free_qty : f.free_qty, f.max_free ?? Infinity);
  const tail = f.repeat ? 'à chaque tranche' : 'une seule fois par commande';
  return { head: `${head}, ${tail}${f.max_free ? ` (au plus ${f.max_free} par commande)` : ''}.`, example: `Exemple : ${n} achetés → ${got} offert${got > 1 ? 's' : ''}.` };
}

export function scopeSentence(f: Form, kindLabels: Record<string, string>) {
  const parts: string[] = [];
  const items = [...f.kinds.map((k) => kindLabels[k] ?? k), ...f.ranges.map((r) => `gamme ${r}`), ...f.products.map((p) => p.sku)];
  const except = f.exclude_products.length ? ` sauf ${f.exclude_products.map((p) => p.sku).join(', ')}` : '';
  parts.push(items.length ? `Articles : ${items.join(', ')}${except}` : `Tous les articles${except}`);
  const who = [...f.channels.map((c) => `canal ${c}`), ...f.countries, ...f.customers];
  parts.push(who.length ? `pour ${who.join(', ')}` : 'pour tous les clients');
  if (f.min_order_amount) parts.push(`dès ${euro(f.min_order_amount)} HT de commande`);
  if (f.valid_from || f.valid_to) parts.push(f.valid_from && f.valid_to ? `du ${frDate(f.valid_from)} au ${frDate(f.valid_to)}` : f.valid_from ? `à partir du ${frDate(f.valid_from)}` : `jusqu'au ${frDate(f.valid_to!)}`);
  return `${parts.join(' · ')}.`;
}

const KIND_LABELS = Object.fromEntries(KINDS.map((k) => [k.id, k.plural]));
const SALEABLE = KINDS.filter((k) => ['finished', 'kit', 'bulk', 'service'].includes(k.id));

export function FreeGoodsRules({ canEdit }: { canEdit: boolean }) {
  const [data, setData] = React.useState<{ rules: FreeRule[]; ranges: string[] } | null>(null);
  const [editing, setEditing] = React.useState<FreeRule | Partial<Form> | null>(null);
  const load = () => api<{ rules: FreeRule[]; ranges: string[] }>('/free-goods-rules').then(setData);
  React.useEffect(() => { void load(); }, []);
  if (!data) return <EmptyState title="Chargement…" />;

  return (
    <div className="app-stack app-rules">
      <div>
        <h2 className="fm-text-heading">Gratuités</h2>
        <p className="app-muted">Vos offres de type « 6 achetés, 1 offert ». Elles s'ajoutent toutes seules aux devis qui remplissent leurs conditions, en ligne à 0 €
          qui garde la valeur du produit. Le commercial voit l'offre appliquée, peut la retirer d'un devis, et reçoit un conseil quand le client est proche de la tranche suivante.
          Une offre ne se supprime pas : on la désactive, pour que les commandes passées gardent son nom.</p>
      </div>
      {canEdit && <div className="app-row app-wrap">
        <Button variant="primary" icon="plus" onClick={() => setEditing({})}>Nouvelle offre</Button>
        {!data.rules.length && MODELS.map((m) => <Button key={m.label} onClick={() => setEditing(m.form)}>{m.label}</Button>)}
      </div>}
      {data.rules.length ? (
        <Table density="compact" rowKey="id" rows={data.rules} columns={[
          { key: 'name', label: 'Offre', primary: true, render: (r: FreeRule) => <span className="app-row">{r.name}{!r.active && <Badge>Désactivée</Badge>}</span> },
          { key: 'rule', label: 'Règle', render: (r: FreeRule) => ruleSentence(r).head },
          { key: 'scope', label: 'Pour', render: (r: FreeRule) => <span className="app-muted">{scopeSentence(r, KIND_LABELS)}</span> },
          { key: 'orders', label: 'Commandes', align: 'right' as const, mono: true },
        ]} actions={canEdit ? (r: FreeRule) => <Button size="sm" variant="ghost" icon="pencil" onClick={() => setEditing(r)}>Modifier</Button> : undefined} />
      ) : <EmptyState title="Aucune offre pour l'instant" description={canEdit ? 'Partez d\'un modèle ci-dessus ou créez la vôtre.' : 'La direction ou la personne qui gère les prix peut en créer.'} />}
      {editing && <RulePanel initial={editing} ranges={data.ranges} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </div>
  );
}

function Chips({ options, value, onChange, label }: { options: { id: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; label: string }) {
  return (
    <div className="app-chips" role="group" aria-label={label}>
      {options.map((o) => <button key={o.id} type="button" className="app-chip" aria-pressed={value.includes(o.id)}
        onClick={() => onChange(value.includes(o.id) ? value.filter((x) => x !== o.id) : [...value, o.id])}>{o.label}</button>)}
    </div>
  );
}

function RulePanel({ initial, ranges, onClose, onSaved }: { initial: FreeRule | Partial<Form>; ranges: string[]; onClose: () => void; onSaved: () => void }) {
  const id = 'id' in initial ? (initial as FreeRule).id : null;
  const [f, setF] = React.useState<Form>({ ...EMPTY, ...initial });
  const [channels, setChannels] = React.useState<{ code: string; name: string }[]>([]);
  const [customers, setCustomers] = React.useState<{ code: string; name: string; country: string | null }[]>([]);
  const [pick, setPick] = React.useState('');
  const [excludePick, setExcludePick] = React.useState('');
  const [gift, setGift] = React.useState(f.reward_product ?? '');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { api('/channels').then(setChannels); api('/customers').then(setCustomers); }, []);
  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const int = (v: string) => Math.max(0, Math.floor(Number(v) || 0));
  const s = ruleSentence(f);

  async function save() {
    setBusy(true); setError(null);
    try {
      const json = {
        name: f.name.trim() || `${f.buy_qty}+${f.free_qty}`, description: f.description, active: f.active, buyQty: f.buy_qty, freeQty: f.free_qty,
        counting: f.counting, reward: f.counting === 'per_article' && f.reward === 'cheapest' ? 'same' : f.reward, rewardProduct: f.reward === 'product' ? f.reward_product : null,
        repeat: f.repeat, maxFree: f.max_free || null, minOrderAmount: f.min_order_amount || null, channels: f.channels, customers: f.customers,
        countries: f.countries, products: f.products.map((p) => p.sku), ranges: f.ranges, kinds: f.kinds,
        excludeProducts: f.exclude_products.map((p) => p.sku), allowRoundUp: f.allow_round_up,
        stackWithRules: f.stack_with_rules, stackWithDiscount: f.stack_with_discount, priority: f.priority, validFrom: f.valid_from || null, validTo: f.valid_to || null,
      };
      await api(id ? `/free-goods-rules/${id}` : '/free-goods-rules', { method: id ? 'PUT' : 'POST', json });
      onSaved();
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Enregistrement impossible.'); } finally { setBusy(false); }
  }

  return (
    <Panel title={id ? `Modifier « ${f.name} »` : 'Nouvelle offre'} onClose={onClose} size="lg"
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" disabled={busy || f.buy_qty < 1 || f.free_qty < 1} onClick={save}>Enregistrer</Button></>}>
      <div className="app-stack">
        {error && <Alert tone="negative">{error}</Alert>}
        <div className="app-rulesentence" aria-live="polite"><strong>{s.head}</strong><br /><span className="app-muted">{s.example} {scopeSentence(f, KIND_LABELS)}</span></div>

        <Input label="Nom de l'offre" value={f.name} placeholder={`${f.buy_qty}+${f.free_qty}`} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ name: e.target.value })}
          hint="C'est ce que le commercial et le client voient sur le devis, par exemple « 6+1 Hammam »." />

        <section className="app-subsection app-stack">
          <h3 className="fm-text-label">L'offre</h3>
          <div className="app-formgrid app-formgrid--2">
            <Input label="Quantité achetée" type="number" min={1} value={f.buy_qty} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ buy_qty: int(e.target.value) })} hint="Le seuil qui déclenche l'offre." />
            <Input label="Quantité offerte" type="number" min={1} value={f.free_qty} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ free_qty: int(e.target.value) })} hint="Ajoutée en plus, à 0 €." />
          </div>
          <RadioGroup label="Comment compter les quantités achetées ?" value={f.counting} onChange={(v: string) => set({ counting: v as Form['counting'], reward: v === 'per_article' && f.reward === 'cheapest' ? 'same' : f.reward })}
            options={[
              { value: 'per_article', label: 'Article par article', hint: '6 savons achetés donnent 1 savon. 3 savons et 3 huiles ne donnent rien.' },
              { value: 'combined', label: 'Tous les articles concernés ensemble', hint: '3 savons et 3 huiles comptent pour 6. Pratique pour une offre sur une gamme.' },
            ]} />
          <RadioGroup label="Qu'est-ce qui est offert ?" value={f.reward} onChange={(v: string) => set({ reward: v as Form['reward'] })}
            options={[
              { value: 'same', label: f.counting === 'combined' ? 'L\'article le plus commandé' : 'Le même article', hint: 'Le client reçoit ce qu\'il a acheté.' },
              ...(f.counting === 'combined' ? [{ value: 'cheapest', label: 'Les moins chers du panier', hint: 'Usage courant du panachage : l\'offert coûte le moins à la marque.' }] : []),
              { value: 'product', label: 'Un article cadeau précis', hint: 'Testeur, miniature, échantillon : il doit exister dans le catalogue.' },
            ]} />
          {f.reward === 'product' && <ArticlePicker label="Article offert" value={gift} onChange={setGift}
            onPick={(h) => { setGift(h.sku); set({ reward_product: h.sku, reward_product_name: h.name }); }} />}
          <Switch label="À chaque tranche" checked={f.repeat} onChange={() => set({ repeat: !f.repeat })}
            hint={f.repeat ? `Activé : ${f.buy_qty * 2} achetés donnent ${f.free_qty * 2} offerts.` : `Désactivé : l'offre ne joue qu'une fois, même pour ${f.buy_qty * 3} achetés.`} />
          <Switch label="Le commercial peut arrondir la tranche entamée" checked={f.allow_round_up} onChange={() => set({ allow_round_up: !f.allow_round_up })}
            hint={f.allow_round_up ? `Activé : sur un devis, il peut offrir la tranche commencée (${f.buy_qty - 1} achetés → ${f.free_qty} offert${f.free_qty > 1 ? 's' : ''}). Le geste est tracé.` : 'Désactivé : seules les tranches complètes donnent des offerts.'} />
          <Input label="Plafond d'offerts par commande (facultatif)" type="number" min={1} value={f.max_free ?? ''}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ max_free: int(e.target.value) || null })} hint="Limite le coût d'une très grosse commande. Vide : pas de plafond." />
        </section>

        <section className="app-subsection app-stack">
          <h3 className="fm-text-label">Sur quels articles</h3>
          <p className="app-muted app-small">Rien de coché : tous les articles vendus. Les critères s'additionnent : un article doit les remplir tous.</p>
          <div><div className="fm-text-label app-small">Types</div><Chips label="Types d'article" options={SALEABLE.map((k) => ({ id: k.id, label: k.plural }))} value={f.kinds} onChange={(kinds) => set({ kinds })} /></div>
          {ranges.length > 0 && <div><div className="fm-text-label app-small">Gammes</div><Chips label="Gammes" options={ranges.map((r) => ({ id: r, label: r }))} value={f.ranges} onChange={(rs) => set({ ranges: rs })} /></div>}
          <ArticlePicker label="Articles précis" value={pick} onChange={setPick} kinds={['finished', 'kit', 'bulk', 'service']} placeholder="Ajouter un article…"
            onPick={(h) => { if (!f.products.some((p) => p.sku === h.sku)) set({ products: [...f.products, { sku: h.sku, name: h.name }] }); setPick(''); }} />
          {f.products.length > 0 && <div className="app-chips">{f.products.map((p) => <Tag key={p.sku} onRemove={() => set({ products: f.products.filter((x) => x.sku !== p.sku) })}>{p.sku} · {p.name}</Tag>)}</div>}
          <ArticlePicker label="Sauf ces articles" value={excludePick} onChange={setExcludePick} kinds={['finished', 'kit', 'bulk', 'service']} placeholder="Exclure un article…"
            onPick={(h) => { if (!f.exclude_products.some((p) => p.sku === h.sku)) set({ exclude_products: [...f.exclude_products, { sku: h.sku, name: h.name }] }); setExcludePick(''); }} />
          <p className="app-muted app-small">Pour sortir de l'offre un échantillon, un accessoire ou un produit déjà en promotion, même s'il fait partie d'un type ou d'une gamme cochés.</p>
          {f.exclude_products.length > 0 && <div className="app-chips">{f.exclude_products.map((p) => <Tag key={p.sku} onRemove={() => set({ exclude_products: f.exclude_products.filter((x) => x.sku !== p.sku) })}>{p.sku} · {p.name}</Tag>)}</div>}
        </section>

        <section className="app-subsection app-stack">
          <h3 className="fm-text-label">Pour quels clients</h3>
          <p className="app-muted app-small">Rien de choisi : tous les clients.</p>
          {channels.length > 0 && <div><div className="fm-text-label app-small">Canaux</div><Chips label="Canaux" options={channels.map((c) => ({ id: c.code, label: c.name || c.code }))} value={f.channels} onChange={(cs) => set({ channels: cs })} /></div>}
          <Input label="Pays (codes à 2 lettres, séparés par des virgules)" value={f.countries.join(', ')} placeholder="FR, BE"
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ countries: e.target.value.toUpperCase().split(/[,\s]+/).filter((x) => /^[A-Z]{2}$/.test(x)) })}
            hint="Pays du client. Un client sans pays compte comme la France." />
          <Select label="Clients précis" value="" onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { if (e.target.value && !f.customers.includes(e.target.value)) set({ customers: [...f.customers, e.target.value] }); }}
            options={[{ value: '', label: 'Ajouter un client…' }, ...customers.filter((c) => !f.customers.includes(c.code)).map((c) => ({ value: c.code, label: `${c.name} (${c.code})` }))]}
            hint="Pour une offre négociée avec un compte : elle ne vaudra que pour lui." />
          {f.customers.length > 0 && <div className="app-chips">{f.customers.map((c) => <Tag key={c} onRemove={() => set({ customers: f.customers.filter((x) => x !== c) })}>{customers.find((x) => x.code === c)?.name ?? c}</Tag>)}</div>}
        </section>

        <section className="app-subsection app-stack">
          <h3 className="fm-text-label">Conditions</h3>
          <Input label="Montant minimum de commande, HT (facultatif)" type="number" min={0} step="0.01" value={f.min_order_amount ?? ''}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ min_order_amount: Number(e.target.value) || null })}
            hint="Total HT des articles payants du devis. En dessous, le commercial voit combien il manque." />
          <div className="app-formgrid app-formgrid--2">
            <Input label="À partir du" type="date" value={f.valid_from ?? ''} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ valid_from: e.target.value || null })} hint="Vide : dès maintenant." />
            <Input label="Jusqu'au" type="date" value={f.valid_to ?? ''} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ valid_to: e.target.value || null })} hint="Vide : sans fin. Pratique pour une opération de Noël ou un salon." />
          </div>
        </section>

        <section className="app-subsection app-stack">
          <h3 className="fm-text-label">Cumul</h3>
          <Switch label="Se cumule avec les autres offres" checked={f.stack_with_rules} onChange={() => set({ stack_with_rules: !f.stack_with_rules })}
            hint={f.stack_with_rules ? 'Activé : un article peut profiter de cette offre et d\'une autre offre cumulable.' : 'Désactivé : un article ne profite que d\'une offre, celle qui passe en premier.'} />
          <Switch label="S'applique aussi aux lignes remisées" checked={f.stack_with_discount} onChange={() => set({ stack_with_discount: !f.stack_with_discount })}
            hint={f.stack_with_discount ? 'Activé : une ligne à −10 % compte quand même pour l\'offre.' : 'Désactivé : remise ou gratuité, pas les deux. Les lignes remisées ne comptent pas.'} />
          <Input label="Ordre de passage" type="number" value={f.priority} onChange={(e: React.ChangeEvent<HTMLInputElement>) => set({ priority: Math.floor(Number(e.target.value) || 0) })}
            hint="Quand plusieurs offres visent le même article, la plus petite valeur passe en premier." />
        </section>

        <Textarea label="Note interne (facultatif)" rows={2} value={f.description ?? ''} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => set({ description: e.target.value || null })} />
        <Switch label="Offre active" checked={f.active} onChange={() => set({ active: !f.active })}
          hint={f.active ? 'Elle s\'applique aux nouveaux devis.' : 'Elle ne s\'applique plus. Les commandes passées gardent leurs offerts.'} />
      </div>
    </Panel>
  );
}
