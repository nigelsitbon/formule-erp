import React from 'react';
import { AppShell, Avatar, Button, EmptyState, Select, Sidebar } from './design-system/Formule.jsx';
import type { IconName } from './design-system/Formule';
import { api } from './api';
import { Login } from './pages/Login';
import { Catalogue } from './pages/Catalogue';
import { ProductSheet } from './pages/ProductSheet';
import { Settings } from './pages/Settings';
import { Home } from './pages/Home';
import { Sales } from './pages/Sales';
import { Production } from './pages/Production';
import { Purchasing } from './pages/Purchasing';
import { Stock } from './pages/Stock';

export interface Me {
  brand: { id: string; name: string; slug: string };
  brands?: { slug: string; name: string }[];
  repriseBc?: boolean;
  user: { name: string; email: string };
  roles: string[];
  permissions: Record<string, 'none' | 'view' | 'edit'>;
  menus: { key: string; label: string }[];
}

const ICONS: Record<string, string> = {
  home: 'house', sales: 'file-text', catalogue: 'package', production: 'flask-conical', stock: 'layout-grid',
  purchasing: 'download', parties: 'users', settings: 'settings',
};
const SLUG: Record<string, string> = {
  home: 'accueil', sales: 'ventes', catalogue: 'catalogue', production: 'fabrication', stock: 'stock',
  purchasing: 'achats', parties: 'tiers', settings: 'parametres',
};

// Routage par l'ancre (#/catalogue/AR004348) : le serveur n'a qu'une page à servir.
function useRoute() {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const [parts, setParts] = React.useState(read);
  React.useEffect(() => {
    const on = () => setParts(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return parts;
}
export const go = (path: string) => { window.location.hash = '#/' + path; };

export function App() {
  const route = useRoute();
  const [me, setMe] = React.useState<Me | null>(null);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(() => {
    setLoading(true);
    api<Me>('/me').then(setMe).catch(() => setMe(null)).finally(() => setLoading(false));
  }, []);
  React.useEffect(load, [load]);

  if (loading) return <AppShell><div /></AppShell>;
  if (!me) return <AppShell><Login onDone={() => { go('accueil'); load(); }} /></AppShell>;

  const section = Object.keys(SLUG).find((k) => SLUG[k] === route[0]) ?? 'home';
  const allowed = me.menus.some((m) => m.key === section);
  const nav = (
    <Sidebar
      brand={(me.brands?.length ?? 0) > 1
        ? <Select aria-label="Marque" value={me.brand.slug} options={me.brands!.map((b) => ({ value: b.slug, label: b.name }))}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
              api('/switch-brand', { json: { brandSlug: e.target.value } }).then(() => { go('accueil'); load(); }).catch(() => null);
            }} />
        : me.brand.name}
      value={allowed ? section : 'home'}
      onChange={(id: string) => go(SLUG[id]!)}
      items={me.menus.map((m) => ({ id: m.key, label: m.label, icon: ICONS[m.key] as IconName }))}
      footer={
        <div className="app-row">
          <Avatar name={me.user.name} size="sm" />
          <Button variant="ghost" size="sm" icon="log-out" onClick={() => { api('/logout', { method: 'POST' }).catch(() => null).finally(() => { setMe(null); go('connexion'); }); }}>Se déconnecter</Button>
        </div>
      }
    />
  );

  let page: React.ReactNode;
  if (!allowed) page = <EmptyState icon="circle-alert" title="Cette page ne fait pas partie de vos accès" description="Demandez à la direction de vous ouvrir ce domaine." />;
  else if (section === 'home') page = <Home me={me} />;
  else if (section === 'catalogue') page = route[1] ? <ProductSheet sku={route[1]} me={me} /> : <Catalogue me={me} />;
  else if (section === 'sales') page = <Sales me={me} route={route} />;
  else if (section === 'purchasing') page = <Purchasing me={me} route={route} />;
  else if (section === 'production') page = <Production me={me} route={route} />;
  else if (section === 'stock') page = <Stock me={me} route={route} />;
  else if (section === 'settings') page = <Settings me={me} tab={route[1]} onChanged={load} />;
  else page = <EmptyState icon="clock" title={`${me.menus.find((m) => m.key === section)?.label} arrive bientôt`} description="Cet écran fait partie des prochaines étapes du MVP." />;

  return <AppShell nav={nav}>{page}</AppShell>;
}
