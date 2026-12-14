-- Isolation entre marques par la base (Row Level Security).
-- L'application ouvre chaque transaction avec set_config('app.brand_id', ...) et, si connu,
-- set_config('app.user_id', ...). Sans contexte, aucune ligne n'est visible : on échoue fermé.
-- FORCE ROW LEVEL SECURITY applique les règles même au propriétaire des tables
-- (sur Scalingo, l'app se connecte avec le compte propriétaire de la base).

CREATE FUNCTION app_brand() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.brand_id', true), '')::uuid $$;

CREATE FUNCTION app_user() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- Toutes les tables qui portent brand_id : même règle
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public' AND c.column_name = 'brand_id'
      AND tb.table_type = 'BASE TABLE' AND c.table_name <> 'memberships'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY brand_isolation ON %I USING (brand_id = app_brand()) WITH CHECK (brand_id = app_brand())', t);
  END LOOP;
END $$;

-- La marque elle-même
ALTER TABLE brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE brands FORCE ROW LEVEL SECURITY;
CREATE POLICY brand_self ON brands
  USING (id = app_brand()
         OR id IN (SELECT brand_id FROM memberships WHERE user_id = app_user()))
  WITH CHECK (id = app_brand());

-- Adhésions : visibles dans la marque courante, et pour l'utilisateur courant (choix de marque à la connexion)
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY membership_access ON memberships
  USING (brand_id = app_brand() OR user_id = app_user())
  WITH CHECK (brand_id = app_brand());

-- Utilisateurs : soi-même, les membres de la marque courante, ou la recherche par e-mail à la connexion
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY user_access ON users
  USING (id = app_user()
         OR email = NULLIF(current_setting('app.login_email', true), '')
         OR id IN (SELECT user_id FROM memberships WHERE brand_id = app_brand()))
  WITH CHECK (true);

-- Numéro suivant d'un document (ex. CDE-000042), sans trou en cas de concurrence
CREATE FUNCTION next_number(p_doc_type text, p_default_prefix text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE v_prefix text; v_value bigint;
BEGIN
  INSERT INTO number_sequences (brand_id, doc_type, prefix)
  VALUES (app_brand(), p_doc_type, p_default_prefix)
  ON CONFLICT (brand_id, doc_type) DO NOTHING;

  UPDATE number_sequences SET next_value = next_value + 1
  WHERE brand_id = app_brand() AND doc_type = p_doc_type
  RETURNING prefix, next_value - 1 INTO v_prefix, v_value;

  RETURN v_prefix || '-' || lpad(v_value::text, 6, '0');
END $$;
