-- Sécurité des connexions : sessions révocables côté serveur, verrouillage après échecs, journal des connexions.

-- Verrouillage progressif d'un compte après plusieurs mots de passe faux
ALTER TABLE users ADD COLUMN failed_logins integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until timestamptz;

-- Une session = une connexion d'un appareil. Le navigateur ne garde qu'un cookie HttpOnly ;
-- la session peut être coupée à tout moment (déconnexion, départ d'un salarié, appareil perdu).
CREATE TABLE auth_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  brand_id      uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  ip            text,
  user_agent    text
);
CREATE INDEX ON auth_sessions (user_id, revoked_at);
ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions FORCE ROW LEVEL SECURITY;
-- Chacun ne voit que ses sessions ; la direction voit celles des membres de sa marque (pour les couper)
CREATE POLICY own_sessions ON auth_sessions
  USING (user_id = app_user() OR brand_id = app_brand())
  WITH CHECK (user_id = app_user() OR brand_id = app_brand());

-- Journal des connexions (réussies, refusées, verrouillages, déconnexions), y compris sans marque connue
CREATE TABLE auth_events (
  id          bigserial PRIMARY KEY,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  email       text,
  kind        text NOT NULL CHECK (kind IN ('login', 'login_failed', 'locked', 'logout', 'revoked')),
  ip          text,
  user_agent  text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON auth_events (user_id, at DESC);
ALTER TABLE auth_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_events FORCE ROW LEVEL SECURITY;
CREATE POLICY auth_events_write ON auth_events FOR INSERT WITH CHECK (true);
CREATE POLICY auth_events_read ON auth_events FOR SELECT USING (user_id = app_user());

-- Le journal d'audit et celui des connexions ne se modifient pas et ne s'effacent pas
CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Journal en ajout seul : % interdit sur %', TG_OP, TG_TABLE_NAME;
END $$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER auth_events_append_only BEFORE UPDATE OR DELETE ON auth_events
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
