import React from 'react';
import { Alert, Button, Input, RadioGroup, Select, Switch, Table, Textarea } from '../design-system/Formule.jsx';
import { api, euro } from '../api';
import { KINDS, type Kind } from '../kinds';

// Réglages « Articles et coûts » : chaque marque a ses règles. Chaque option dit ce qu'elle change.
interface Rule { prefix: string; digits: number }
interface ChannelRule { method: 'manual' | 'coef'; coef: number; rounding: 'none' | 'cent10' | 'end90' | 'unit' }
interface Settings {
  codification: { separator: '-' | '' | '.'; rules: Record<Kind, Rule> };
  costing?: { reference: 'cheapest' | 'latest'; includeScrap: boolean; defaultBatch: number; quoteWarningDays: number };
  pricing?: { channels: Record<string, ChannelRule> };
  company?: Company;
}
interface Company { legalName: string; address: string; siren: string; vatNumber: string; legalForm: string; rcs: string; iban: string; bic: string; email: string; phone: string }
const COMPANY_FIELDS: { key: keyof Company; label: string; hint?: string; long?: boolean }[] = [
  { key: 'legalName', label: 'Raison sociale', hint: 'Telle qu’inscrite au registre, par exemple « Maison Démo SAS ».' },
  { key: 'legalForm', label: 'Forme et capital', hint: 'Par exemple « SAS au capital de 10 000 € ».' },
  { key: 'address', label: 'Adresse du siège', long: true },
  { key: 'siren', label: 'SIREN' },
  { key: 'rcs', label: 'RCS', hint: 'Par exemple « RCS Paris 123 456 789 ».' },
  { key: 'vatNumber', label: 'N° de TVA intracommunautaire' },
  { key: 'iban', label: 'IBAN', hint: 'Imprimé sur la facture pour le virement.' },
  { key: 'bic', label: 'BIC' },
  { key: 'email', label: 'E-mail de facturation' },
  { key: 'phone', label: 'Téléphone' },
];
const EXAMPLE_COST = 2.37;
function round(r: ChannelRule, cost: number) {
  const raw = cost * r.coef;
  if (r.rounding === 'cent10') return Math.ceil(raw * 10) / 10;
  if (r.rounding === 'unit') return Math.ceil(raw);
  if (r.rounding === 'end90') return Math.max(0, Math.ceil(raw - 0.9)) + 0.9;
  return Math.round(raw * 100) / 100;
}

export function BrandRules({ canEdit, only }: { canEdit: boolean; only: 'articles' | 'company' }) {
  const [s, setS] = React.useState<Settings | null>(null);
  const [channels, setChannels] = React.useState<{ code: string; name: string }[]>([]);
  const [saved, setSaved] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { api<Settings>('/settings/brand').then(setS); api('/channels').then(setChannels); }, []);
  if (!s) return null;

  const code = (r: Rule) => `${r.prefix}${r.prefix ? s.codification.separator : ''}${'1'.padStart(r.digits, '0')}`;
  const setRule = (k: Kind, patch: Partial<Rule>) => setS({ ...s, codification: { ...s.codification, rules: { ...s.codification.rules, [k]: { ...s.codification.rules[k], ...patch } } } });
  const channelRule = (c: string): ChannelRule => s.pricing?.channels[c] ?? { method: 'manual', coef: 3, rounding: 'none' };
  const setChannel = (c: string, patch: Partial<ChannelRule>) => setS({ ...s, pricing: { channels: { ...s.pricing!.channels, [c]: { ...channelRule(c), ...patch } } } });

  async function save() {
    setError(null); setSaved(null);
    try { setS(await api<Settings>('/settings/brand', { method: 'PUT', json: s })); setSaved('Réglages enregistrés.'); }
    catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="app-stack app-rules">
      {error && <Alert tone="negative">{error}</Alert>}
      {saved && <Alert tone="positive" onClose={() => setSaved(null)}>{saved}</Alert>}

      {only === 'articles' && <section className="app-stack">
        <div>
          <h2 className="fm-text-heading">Codification des articles</h2>
          <p className="app-muted">À la création d'un article, le code est proposé selon son type : un préfixe, puis un numéro qui suit le plus grand déjà pris.
            Un code reconnaissable d'un coup d'œil évite les erreurs en atelier et chez le logisticien. Un code attribué est figé : il ne change plus, même si vous modifiez ces règles. À l'import, vos anciens codes peuvent être gardés comme « ancienne référence ».</p>
        </div>
        <Select label="Séparateur" value={s.codification.separator} disabled={!canEdit}
          onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setS({ ...s, codification: { ...s.codification, separator: e.target.value as '-' } })}
          options={[{ value: '-', label: 'Tiret : PF-00001' }, { value: '.', label: 'Point : PF.00001' }, { value: '', label: 'Aucun : PF00001' }]} />
        <Table density="compact" rowKey="id" rows={KINDS} columns={[
          { key: 'label', label: 'Type d\'article', primary: true },
          { key: 'prefix', label: 'Préfixe', render: (k: (typeof KINDS)[number]) => <input className="app-cell app-mono app-cell--boxed" value={s.codification.rules[k.id].prefix} disabled={!canEdit}
              aria-label={`Préfixe ${k.label}`} maxLength={6} onChange={(e) => setRule(k.id, { prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} /> },
          { key: 'digits', label: 'Chiffres', render: (k: (typeof KINDS)[number]) => <select className="app-cell app-cell--boxed" value={s.codification.rules[k.id].digits} disabled={!canEdit}
              aria-label={`Chiffres ${k.label}`} onChange={(e) => setRule(k.id, { digits: Number(e.target.value) })}>{[3, 4, 5, 6, 7, 8].map((d) => <option key={d} value={d}>{d}</option>)}</select> },
          { key: 'example', label: 'Premier code', mono: true, align: 'right' as const, render: (k: (typeof KINDS)[number]) => code(s.codification.rules[k.id]) },
        ]} />
      </section>}

      {only === 'articles' && s.costing && <section className="app-stack">
        <div>
          <h2 className="fm-text-heading">Coût de revient</h2>
          <p className="app-muted">Le coût d'un produit additionne ses composants (au prix fournisseur) et la façon. Un coffret additionne le coût des produits qu'il contient.</p>
        </div>
        <RadioGroup label="Quand un produit a plusieurs nomenclatures (deux façonniers), laquelle donne son coût ?" value={s.costing.reference}
          onChange={(v: string) => { if (canEdit) setS({ ...s, costing: { ...s.costing!, reference: v as 'cheapest' } }); }}
          options={[
            { value: 'cheapest', label: 'La moins chère', hint: 'Prudent pour fixer les prix si vous produisez surtout chez le façonnier le plus compétitif.' },
            { value: 'latest', label: 'La plus récente', hint: 'Plus juste si vous changez de façonnier : la dernière nomenclature saisie fait foi.' },
          ]} />
        <Switch label="Compter les pertes de fabrication" checked={s.costing.includeScrap} disabled={!canEdit}
          onChange={() => setS({ ...s, costing: { ...s.costing!, includeScrap: !s.costing!.includeScrap } })}
          hint="Avec 3 % de perte, on paie 1,03 unité de composant pour 1 utile. Désactivé, le coût ignore la casse et les restes en cuve." />
        <div className="app-formgrid app-formgrid--2">
          <Input label="Série de référence" inputMode="numeric" value={String(s.costing.defaultBatch)} disabled={!canEdit}
            hint="Les coûts affichés dans le catalogue sont calculés pour cette quantité, au palier de prix des devis."
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s, costing: { ...s.costing!, defaultBatch: Number(e.target.value.replace(/\D/g, '')) || 1 } })} />
          <Input label="Alerter avant la fin d'un devis (jours)" inputMode="numeric" value={String(s.costing.quoteWarningDays)} disabled={!canEdit}
            hint="Un prix dont le devis expire bientôt est signalé en orange, pour relancer le fournisseur à temps."
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s, costing: { ...s.costing!, quoteWarningDays: Number(e.target.value.replace(/\D/g, '')) } })} />
        </div>
      </section>}

      {only === 'articles' && s.pricing && <section className="app-stack">
        <div>
          <h2 className="fm-text-heading">Prix de vente conseillés</h2>
          <p className="app-muted">Pour chaque canal, choisissez si le prix se saisit librement ou se calcule à partir du coût de revient.
            Le prix calculé est un conseil affiché sur la fiche produit : le prix appliqué reste celui que vous fixez.</p>
        </div>
        <Table density="compact" rowKey="code" rows={channels} columns={[
          { key: 'name', label: 'Canal', primary: true },
          { key: 'method', label: 'Méthode', render: (c: { code: string }) => <select className="app-cell app-cell--boxed" value={channelRule(c.code).method} disabled={!canEdit}
              aria-label={`Méthode ${c.code}`} onChange={(e) => setChannel(c.code, { method: e.target.value as 'manual' })}>
              <option value="manual">Saisi à la main</option><option value="coef">Coût × coefficient</option></select> },
          { key: 'coef', label: 'Coefficient', render: (c: { code: string }) => channelRule(c.code).method === 'coef'
            ? <input className="app-cell app-mono app-cell--boxed" inputMode="decimal" value={String(channelRule(c.code).coef).replace('.', ',')} disabled={!canEdit} aria-label={`Coefficient ${c.code}`}
                onChange={(e) => setChannel(c.code, { coef: Number(e.target.value.replace(',', '.')) || 1 })} /> : '—' },
          { key: 'rounding', label: 'Arrondi', render: (c: { code: string }) => channelRule(c.code).method === 'coef'
            ? <select className="app-cell app-cell--boxed" value={channelRule(c.code).rounding} disabled={!canEdit} aria-label={`Arrondi ${c.code}`}
                onChange={(e) => setChannel(c.code, { rounding: e.target.value as 'none' })}>
                <option value="none">Au centime</option><option value="cent10">Aux 10 centimes supérieurs</option>
                <option value="end90">Finir en ,90</option><option value="unit">À l'euro supérieur</option></select> : '—' },
          { key: 'example', label: `Exemple pour un coût de ${euro(EXAMPLE_COST)}`, align: 'right' as const, mono: true,
            render: (c: { code: string }) => (channelRule(c.code).method === 'coef' ? euro(round(channelRule(c.code), EXAMPLE_COST)) : 'prix libre') },
        ]} />
      </section>}

      {only === 'company' && s.company && <section className="app-stack">
        <div>
          <h2 className="fm-text-heading">Société : en-tête des bons de livraison et des factures</h2>
          <p className="app-muted">Une facture doit porter la raison sociale, l'adresse, le SIREN et le n° de TVA du vendeur.
            Ce qui est rempli ici s'imprime en haut des BL et des factures ; tant qu'un champ manque, la facture le signale à l'impression.</p>
        </div>
        <div className="app-formgrid app-formgrid--2">
          {COMPANY_FIELDS.map((f) => f.long
            ? <Textarea key={f.key} label={f.label} hint={f.hint} rows={3} value={s.company![f.key]} disabled={!canEdit}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setS({ ...s, company: { ...s.company!, [f.key]: e.target.value } })} />
            : <Input key={f.key} label={f.label} hint={f.hint} value={s.company![f.key]} disabled={!canEdit}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setS({ ...s, company: { ...s.company!, [f.key]: e.target.value } })} />)}
        </div>
      </section>}

      {canEdit && <div className="app-actions"><Button variant="primary" onClick={save}>Enregistrer les réglages</Button></div>}
    </div>
  );
}
