-- Reprise de 0008 : la mise à jour des anciens « composants » doit passer outre l'isolation par marque
-- (la migration ne s'exécute pour aucune marque en particulier). Le propriétaire des tables lève FORCE le temps de l'UPDATE.
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;
UPDATE products SET kind = 'raw_material' WHERE kind = 'component' AND (unit IN ('kg', 'g', 'l', 'ml') OR name ~* '\((kg|g|l|ml)\)');
UPDATE products SET kind = 'packaging' WHERE kind = 'component';
ALTER TABLE products FORCE ROW LEVEL SECURITY;
