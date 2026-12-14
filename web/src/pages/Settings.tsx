import React from 'react';
import { Alert, Badge, Button, Checkbox, EmptyState, FileUpload, Input, Link, Modal, PageHeader, Select, Table, Tabs } from '../design-system/Formule.jsx';
import { api, ApiError } from '../api';
import { go, type Me } from '../App';
import { roleLabel } from './Home';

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
    { id: 'membres', label: 'Membres' },
    { id: 'droits', label: 'Droits par rôle' },
  ];
  const current = tabs.some((t) => t.id === tab) ? tab! : tabs[0]!.id;
  return (
    <div className="app-page">
      <PageHeader title="Paramètres" description="Catalogue, équipe et accès de chaque rôle." />
      <Tabs label="Sections des paramètres" items={tabs} value={current} onChange={(id: string) => go(`parametres/${id}`)} />
      {current === 'import' && <ImportCatalogue />}
      {current === 'membres' && <Members me={me} canEdit={canEdit} />}
      {current === 'droits' && <Matrix canEdit={canEdit} onChanged={onChanged} />}
    </div>
  );
}

// ------------------------------------------------------------------ Import
interface Report { ok: boolean; saved: boolean; counts: Record<string, number>; errors: { sheet: string; row: number; message: string }[] }
const COUNT: Record<string, string> = { tiers: 'Tiers', produits: 'Produits', achats: 'Prix d\'achat', nomenclatures: 'Nomenclatures', prix: 'Prix de vente', stock: 'Lignes de stock' };

function ImportCatalogue() {
  const [file, setFile] = React.useState<File | null>(null);
  const [report, setReport] = React.useState<Report | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function send(f: File, dryRun: boolean) {
    setBusy(true); setError(null);
    try {
      setReport(await api<Report>(`/import/catalogue${dryRun ? '?dryRun=true' : ''}`, { method: 'POST', body: f, contentType: 'application/octet-stream' }));
    } catch (e) { setReport(null); setError((e as Error).message); } finally { setBusy(false); }
  }
  const pick = (files: FileList | File[]) => { const f = Array.from(files)[0]; if (f) { setFile(f); setReport(null); void send(f, true); } };

  return (
    <div className="app-stack app-narrow">
      <p className="app-muted">
        Déposez votre classeur. Nous le vérifions d'abord sans rien enregistrer, puis vous validez.
        Vous pouvez réimporter le même fichier corrigé : rien ne sera créé en double.{' '}
        <Link href="/modele-import-catalogue.xlsx" download>Télécharger le modèle</Link>
      </p>
      <FileUpload accept=".xlsx" multiple={false} onFiles={pick} title="Déposez votre classeur .xlsx ici"
        hint="Feuilles reconnues : Tiers, Produits, Achats, Nomenclatures, Prix, Stock. 10 Mo maximum." />
      {busy && <Alert tone="info">Vérification de {file?.name}…</Alert>}
      {error && <Alert tone="negative">{error}</Alert>}
      {report && !busy && <>
        {report.saved && <Alert tone="positive" title="Catalogue enregistré">Les données sont maintenant dans votre espace.</Alert>}
        {!report.saved && report.ok && <Alert tone="info" title="Le fichier est correct" action={<Button variant="primary" onClick={() => file && send(file, false)}>Enregistrer l'import</Button>}>
          Rien n'est encore enregistré. Voici ce qui sera créé ou mis à jour.</Alert>}
        {!report.ok && <Alert tone="negative" title={`${report.errors.length} ligne${report.errors.length > 1 ? 's' : ''} à corriger`}>
          Rien n'a été enregistré. Corrigez le fichier puis déposez-le à nouveau.</Alert>}
        <Table density="compact" rowKey="k" rows={Object.entries(report.counts).map(([k, n]) => ({ k, n }))} columns={[
          { key: 'k', label: 'Feuille', primary: true, render: (r: { k: string }) => COUNT[r.k] ?? r.k },
          { key: 'n', label: 'Lignes', align: 'right' as const, mono: true, render: (r: { n: number }) => r.n.toLocaleString('fr-FR') },
        ]} />
        {report.errors.length > 0 && <Table density="compact" rowKey={(r: { sheet: string; row: number; message: string }) => `${r.sheet}-${r.row}-${r.message}`} rows={report.errors} columns={[
          { key: 'sheet', label: 'Feuille' },
          { key: 'row', label: 'Ligne', align: 'right' as const, mono: true },
          { key: 'message', label: 'Problème', primary: true },
        ]} />}
      </>}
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
    <Modal title={member ? `Modifier ${member.name}` : 'Ajouter un membre'} onClose={onClose}
      footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" type="submit" form={formId}>Enregistrer</Button></>}>
      <form id={formId} className="app-stack" onSubmit={submit}>
        {error && <Alert tone="negative">{error}</Alert>}
        <Input name="name" label="Nom" defaultValue={member?.name} required />
        {!member && <>
          <Input name="email" type="email" label="E-mail" required />
          <Input name="password" type="text" label="Mot de passe provisoire" minLength={10} required hint="À transmettre à la personne. 10 caractères minimum." />
        </>}
        <fieldset className="app-roles">
          <legend className="fm-text-label">Rôles</legend>
          {ROLES.map((r) => <Checkbox key={r} label={roleLabel(r)} checked={roles.includes(r)}
            onChange={() => setRoles(roles.includes(r) ? roles.filter((x) => x !== r) : [...roles, r])} />)}
        </fieldset>
      </form>
    </Modal>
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
