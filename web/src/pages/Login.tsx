import React from 'react';
import { Alert, Button, Input, Tabs } from '../design-system/Formule.jsx';
import { api } from '../api';

// Connexion, ou création d'une marque : la personne qui s'inscrit devient la direction.
export function Login({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = React.useState<'login' | 'signup'>('login');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [signupOpen, setSignupOpen] = React.useState(false);
  React.useEffect(() => { api<{ signupOpen: boolean }>('/auth/config').then((c) => setSignupOpen(c.signupOpen)).catch(() => null); }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true); setError(null);
    try {
      if (mode === 'login') {
        await api('/login', { json: { email: f.email, password: f.password } });
      } else {
        const slug = f.brandName!.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        await api('/signup', { json: { brandName: f.brandName, slug, name: f.name, email: f.email, password: f.password } });
      }
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally { setBusy(false); }
  }

  return (
    <div className="app-auth">
      <div className="app-stack">
        <div>
          <div className="fm-text-caption app-muted">Formule</div>
          <h1 className="fm-text-title">{mode === 'login' ? 'Connexion' : 'Créer votre marque'}</h1>
        </div>
        {signupOpen && <Tabs label="Choix" value={mode} onChange={(v: string) => { setMode(v as 'login' | 'signup'); setError(null); }}
          items={[{ id: 'login', label: 'Se connecter' }, { id: 'signup', label: 'Nouvelle marque' }]} />}
        {error && <Alert tone="negative">{error}</Alert>}
        <form className="app-stack" onSubmit={submit}>
          {mode === 'signup' && <>
            <Input name="brandName" label="Nom de la marque" required autoComplete="organization" />
            <Input name="name" label="Votre nom" required autoComplete="name" />
          </>}
          <Input name="email" type="email" label="E-mail" required autoComplete="email" />
          <Input name="password" type="password" label="Mot de passe" required minLength={mode === 'signup' ? 12 : 1}
            hint={mode === 'signup' ? '12 caractères minimum' : undefined}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          <Button type="submit" variant="primary" block disabled={busy}>
            {busy ? 'Un instant…' : mode === 'login' ? 'Se connecter' : 'Créer la marque'}
          </Button>
        </form>
      </div>
    </div>
  );
}
