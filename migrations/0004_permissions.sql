-- Droits par rôle, réglables par chaque marque.
-- 8 domaines × 3 niveaux. Les droits d'un utilisateur = le plus haut niveau parmi ses rôles.
-- Ils sont relus à chaque requête : un changement de la direction s'applique tout de suite.

CREATE TYPE permission_level AS ENUM ('none', 'view', 'edit');   -- l'ordre compte : none < view < edit

CREATE TABLE role_permissions (
  brand_id  uuid NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  role      member_role NOT NULL,
  domain    text NOT NULL CHECK (domain IN ('sales', 'sale_prices', 'costs', 'purchasing', 'production', 'stock', 'invoicing', 'settings')),
  level     permission_level NOT NULL,
  PRIMARY KEY (brand_id, role, domain)
);
SELECT apply_brand_isolation('role_permissions');

-- Réglage proposé au départ (schéma validé le 15/12/2026). Colonnes dans l'ordre :
-- ventes, prix de vente, coûts et marges, achats, fabrication, stock, factures et encaissements, paramètres.
CREATE FUNCTION seed_default_permissions(p_brand uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO role_permissions (brand_id, role, domain, level)
  SELECT p_brand, r.role::member_role, d.domain,
         (CASE substr(r.grid, d.pos, 1) WHEN 'M' THEN 'edit' WHEN 'V' THEN 'view' ELSE 'none' END)::permission_level
  FROM (VALUES
    ('direction',     'MMMMMMMM'),
    ('commercial',    'MV---VV-'),
    ('adv',           'MV---VM-'),
    ('compta',        'VVVVVVM-'),
    ('marketing',     'VM---V--'),
    ('supply',        'V-VMMM--'),
    ('appro',         'V-VMMM--'),
    ('stock',         'V--VVM--'),
    ('ecommerce',     'VM---VV-'),
    ('reglementaire', '---VVV--')
  ) AS r(role, grid)
  CROSS JOIN (VALUES (1, 'sales'), (2, 'sale_prices'), (3, 'costs'), (4, 'purchasing'),
                     (5, 'production'), (6, 'stock'), (7, 'invoicing'), (8, 'settings')) AS d(pos, domain)
  ON CONFLICT DO NOTHING
$$;

-- Marques inscrites avant cette migration : le réglage par défaut est posé à leur première requête
-- (les règles d'isolation empêchent une migration sans contexte de lister les marques).
