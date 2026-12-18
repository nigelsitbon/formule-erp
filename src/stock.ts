import type pg from 'pg';
import { HttpError } from './errors.js';

// Règles communes à tout ce qui sort du stock.
//
// 1. Un seul écrivain à la fois par article : toute opération qui réserve ou retire du stock prend ce verrou
//    (verrou de transaction PostgreSQL, relâché au COMMIT). Les entrées (réception, retour) n'en ont pas besoin.
// 2. On ne retire jamais plus que le physique d'un lot dans un emplacement.
// 3. Si le physique tombe sous les réservations, les réservations libres (pas encore sur un BL) sont réduites :
//    la quantité revient en reliquat sur les commandes, la plus récente d'abord. Une réservation déjà sur un BL en
//    préparation ne bouge pas : il faut d'abord confirmer ou annuler ce BL.

export async function lockProduct(db: pg.PoolClient, productId: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [productId]);
}

export async function onHand(db: pg.PoolClient, productId: string, locationId: string, lotId: string | null) {
  return Number((await db.query<{ q: string }>(
    `SELECT COALESCE(SUM(qty), 0) AS q FROM stock_movements WHERE product_id = $1 AND location_id = $2 AND lot_id IS NOT DISTINCT FROM $3`,
    [productId, locationId, lotId])).rows[0]!.q);
}

// À appeler après une sortie de stock non prévue (écart d'inventaire, perte, écart au dépôt).
export async function trimReservations(db: pg.PoolClient, productId: string, locationId: string, lotId: string | null) {
  const left = await onHand(db, productId, locationId, lotId);
  const resv = (await db.query<{ id: string; qty: string; shipment_line_id: string | null }>(
    `SELECT r.id, r.qty, r.shipment_line_id FROM stock_reservations r
     WHERE r.product_id = $1 AND r.location_id = $2 AND r.lot_id IS NOT DISTINCT FROM $3
     ORDER BY (r.shipment_line_id IS NOT NULL) DESC, r.created_at`, [productId, locationId, lotId])).rows;
  let room = left;
  for (const r of resv) {
    const q = Number(r.qty);
    if (room >= q) { room -= q; continue; }
    if (r.shipment_line_id) throw new HttpError(409, 'Ce stock est sur un bon de livraison en préparation : confirmez ou annulez ce bon d\'abord');
    if (room <= 0) await db.query('DELETE FROM stock_reservations WHERE id = $1', [r.id]);
    else await db.query('UPDATE stock_reservations SET qty = $2 WHERE id = $1', [r.id, room]);
    room = 0;
  }
}

// Sortie contrôlée : verrou, pas de physique négatif, réservations ajustées.
export async function removeStock(db: pg.PoolClient, m: { productId: string; locationId: string; lotId: string | null; qty: number;
  kind: string; reason?: string | null; sourceType?: string | null; sourceId?: string | null; proofRef?: string | null; proofDate?: string | null }) {
  await lockProduct(db, m.productId);
  const have = await onHand(db, m.productId, m.locationId, m.lotId);
  if (have + 1e-9 < m.qty) throw new HttpError(409, `Stock insuffisant : ${have} en stock, ${m.qty} à sortir`);
  await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, source_type, source_id, proof_ref, proof_date, created_by)
                  VALUES (app_brand(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, app_user())`,
    [m.productId, m.locationId, m.lotId, -m.qty, m.kind, m.reason ?? null, m.sourceType ?? null, m.sourceId ?? null, m.proofRef ?? null, m.proofDate ?? null]);
  await trimReservations(db, m.productId, m.locationId, m.lotId);
}

// Transfert d'un emplacement à un autre : deux mouvements qui s'annulent, même source.
export async function transfer(db: pg.PoolClient, m: { productId: string; from: string; to: string; lotId: string | null; qty: number;
  reason: string; sourceType: string; sourceId: string }) {
  await lockProduct(db, m.productId);
  const have = await onHand(db, m.productId, m.from, m.lotId);
  if (have + 1e-9 < m.qty) throw new HttpError(409, `Stock insuffisant pour le transfert : ${have} en stock, ${m.qty} à déplacer`);
  await db.query(`INSERT INTO stock_movements (brand_id, product_id, location_id, lot_id, qty, kind, reason, source_type, source_id, created_by)
                  VALUES (app_brand(), $1, $2, $3, $4, 'transfer_out', $5, $6, $7, app_user()),
                         (app_brand(), $1, $8, $3, $9, 'transfer_in', $5, $6, $7, app_user())`,
    [m.productId, m.from, m.lotId, -m.qty, m.reason, m.sourceType, m.sourceId, m.to, m.qty]);
  await trimReservations(db, m.productId, m.from, m.lotId);
}

// Emplacement rattaché à un entrepôt : « écarts à vérifier » (quarantine) ou « défectueux » (defective). Créé au premier besoin.
export async function childLocation(db: pg.PoolClient, warehouseId: string, kind: 'quarantine' | 'defective') {
  const w = (await db.query<{ code: string; name: string }>('SELECT code, name FROM locations WHERE id = $1', [warehouseId])).rows[0]!;
  const suffix = kind === 'quarantine' ? 'ECARTS' : 'DEFECT';
  const name = kind === 'quarantine' ? `Écarts à vérifier · ${w.name}` : `Défectueux · ${w.name}`;
  const r = await db.query<{ id: string }>(
    `INSERT INTO locations (brand_id, code, name, kind, parent_id) VALUES (app_brand(), $1, $2, $3::location_kind, $4)
     ON CONFLICT (brand_id, code) DO UPDATE SET parent_id = COALESCE(locations.parent_id, EXCLUDED.parent_id) RETURNING id`,
    [`${w.code}-${suffix}`, name, kind, warehouseId]);
  return r.rows[0]!.id;
}
