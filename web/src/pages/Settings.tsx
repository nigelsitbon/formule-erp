import React from 'react';
import { Alert, Badge, Button, Checkbox, EmptyState, Input, PageHeader, Select, Table, Tabs } from '../design-system/Formule.jsx';
import { Panel } from '../components/Panel';
import { api, ApiError } from '../api';
import { go, type Me } from '../App';
import { roleLabel } from './Home';
import { ImportWizard } from './ImportWizard';
import { BrandRules } from './BrandRules';
import { FreeGoodsRules } from './FreeGoodsRules';
import { RepriseBc } from './RepriseBc';
import { PaymentTerms } from './PaymentTerms';

const ROLES = ['direction', 'commercial', 'adv', 'compta', 'marketing', 'supply', 'appro', 'stock', 'ecommerce', 'reglementaire'];
const DOMAIN: Record<string, string> = {
  sales: 'Ventes', sale_prices: 'Prix de vente', costs: 'Coûts de revient', purchasing: 'Achats',
  production: 'Fabrication', stock: 'Stock', invoicing: 'Facturation', settings: 'Paramètres',
};
const LEVEL = [{ value: 'none', label: 'Masqué' }, { value: 'view', label: 'Voir' }, { value: 'edit', label: 'Modifier' }];

export function Settings({ me, tab, onChanged }: { me: Me; tab?: string; onChanged: () => void }) {
  const canEdit = me.permissions.settings === 'edit';
  const tabs = [
    ...(canEdit ? [{ id: 'import', label: 'Import Excel' }] : []),
    { id: 'articles', label: 'Articles et coûts' },
    { id: 'societe', label: 'Société' },
    ...(me.permissions.sales !== 'none' ? [{ id: 'gratuites', label: 'Gratuités' }] : []),
    ...(me.permissions.sales !== 'none' || me.permissions.invoicing !== 'none' ? [{ id: 'paiement', label: 'Conditions de paiement' }] : []),
    { id: 'membres', label: 'Membres' },
    { id: 'droits', label: 'Droits par rôle' },
    ...(me.repriseBc ? [{ id: 'reprise-bc', label: 'Reprise BC' }] : []),
  ];
  const current = tabs.some((t) => t.id === tab) ? tab! : tabs[0]!.id;
  return (
    <div className="app-page">
      <PageHeader title="Paramètres" description="Catalogue, règles de la marque, équipe et accès de chaque rôle." />
      <Tabs label="Sections des paramètres" items={tabs} value={current} onChange={(id: string) => go(`parametres/${id}`)} />
      {current === 'import' && <ImportWizard />}
      {current === 'articles' && <BrandRules canEdit={canEdit} only="articles" />}
      {current === 'societe' && <BrandRules canEdit={canEdit} only="company" />}
      {current === 'gratuites' && <FreeGoodsRules canEdit={me.permissions.sale_prices === 'edit'} />}
      {current === 'paiement' && <PaymentTerms canEdit={me.permissions.invoicing === 'edit' || canEdit} />}
      {current === 'membres' && <Members me={me} canEdit={canEdit} />}
      {current === 'droits' && <Matrix canEdit={canEdit} onChanged={onChanged} />}
      {current === 'reprise-bc' && <RepriseBc onChanged={onChanged} />}
    </div>
  );
}

// ------------------------------------------------------------------ Membres
interface Member { email: string; name: string; roles: string[] }

function Members({ me, canEdit }: { me: Me; canEdit: boolean }) {
  const [rows, setRows] = React.useState<Member[] | null>(null);
  const [editing, setEditing] = React.useState<Member | 'new' | null>(null);
  const load = () => api<Member[]>('/settings/members').then(setRows);
  React.useEffect(() => { void load(); }, []);

  return (
    <div className="app-stack">
      {canEdit && <div className="app-toolbar"><Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Ajouter un membre</Button></div>}
      <Table density="compact" rowKey="email" rows={rows ?? []} loading={!rows}
        columns={[
          { key: 'name', label: 'Nom', primary: true, render: (m: Member) => <span className="app-row">{m.name}{m.email === me.user.email && <Badge>Vous</Badge>}</span> },
          { key: 'email', label: 'E-mail' },
          { key: 'roles', label: 'Rôles', render: (m: Member) => <span className="app-row app-wrap">{m.roles.map((r) => <Badge key={r} tone={r === 'direction' ? 'accent' : 'neutral'}>{roleLabel(r)}</Badge>)}</span> },
        ]}
        actions={canEdit ? (m: Member) => <Button size="sm" variant="ghost" icon="pencil" onClick={() => setEditing(m)}>Modifier</Button> : undefined} />
      {editing && <MemberForm member={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </div>
  );
}

function MemberForm({ member, onClose, onSaved }: { member: Member | null; onClose: () => void; onSaved: () => void }) {
  const [roles, setRoles] = React.useState<string[]>(member?.roles ?? []);
  const [error, setError] = React.useState<string | null>(null);
  const formId = 'member-form';
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    if (!roles.length) { setError('Choisissez au moins un rôle.'); return; }
    try {
      await api('/settings/members', { method: 'PUT', json: { email: member?.email ?? f.email, name: f.name, roles, ...(f.password ? { password: f.password } : {}) } });
      onSaved();
    } catch (err) { setError(err instanceof ApiError ? err.message : 'Enregistrement impossible.'); }
  }
  return (
    <Panel title={member ? `Modifier ${member.name}` : 'Ajouter un membre'} onClose={onClose}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form={formId}>Enregistrer</Button></>}>
      <form id={formId} className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input name="name" label="Nom" defaultValue={member?.name} required />
        {!member && <>
          <Input name="email" type="email" label="E-mail" required />
          <Input name="password" type="text" label="Mot de passe provisoire" minLength={12} required hint="À transmettre à la personne. 12 caractères minimum." />
        </>}
        <fieldset className="app-roles">
          <legend className="fm-text-label">Rôles</legend>
          {ROLES.map((r) => <Checkbox key={r} label={roleLabel(r)} checked={roles.includes(r)}
            onChange={() => setRoles(roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r])} />)}
        </fieldset>
      </form>
    </Panel>
  );
}

// ------------------------------------------------------------------ Matrice des droits
function Matrix({ canEdit, onChanged }: { canEdit: boolean; onChanged: () => void }) {
  const [data, setData] = React.useState<{ domains: string[]; matrix: Record<string, Record<string, string>> } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  React.useEffect(() => { api('/settings/permissions').then(setData).catch((e) => setError(e.message)); }, []);
  if (error) return <Alert tone="negative">{error}</Alert>;
  if (!data) return <EmptyState title="Chargement…" />;

  async function set(role: string, domain: string, level: string) {
    const prev = data!.matrix[role]![domain]!;
    setData({ ...data!, matrix: { ...data!.matrix, [role]: { ...data!.matrix[role], [domain]: level } } });
    try { await api('/settings/permissions', { method: 'PUT', json: { role, domain, level } }); onChanged(); }
    catch (e) {
      setData((d) => d && { ...d, matrix: { ...d.matrix, [role]: { ...d.matrix[role], [domain]: prev } } });
      setSaveError((e as Error).message);
    }
  }

  const rows = ROLES.filter((r) => data.matrix[r]).map((role) => ({ role }));
  return (
    <div className="app-stack">
      <p className="app-muted">
        Chaque rôle voit seulement les pages et les données de ses domaines. Une personne qui cumule plusieurs rôles
        reçoit le niveau le plus élevé. La direction garde toujours tous les accès. Les changements s'appliquent immédiatement.
      </p>
      {saveError && <Alert tone="negative" onClose={() => setSaveError(null)}>{saveError}</Alert>}
      <Table className="app-matrix" density="compact" rowKey="role" rows={rows} responsive="scroll" columns={[
        { key: 'role', label: 'Rôle', primary: true, render: (r: { role: string }) => roleLabel(r.role) },
        ...data.domains.map((d) => ({
          key: d, label: DOMAIN[d] ?? d,
          render: (r: { role: string }) => {
            const level = data.matrix[r.role]![d] ?? 'none';
            if (!canEdit || r.role === 'direction') return <LevelBadge level={level} />;
            return <Select aria-label={`${roleLabel(r.role)}, ${DOMAIN[d]}`} options={LEVEL} value={level}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => set(r.role, d, e.target.value)} />;
          },
        })),
      ]} />
    </div>
  );
}

function LevelBadge({ level }: { level: string }) {
  if (level === 'edit') return <Badge tone="accent">Modifier</Badge>;
  if (level === 'view') return <Badge>Voir</Badge>;
  return <span className="app-muted">Masqué</span>;
}
