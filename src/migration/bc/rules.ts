// Règles de nettoyage d'une reprise Business Central. Elles sont écrites ici, en clair, pour être relues
// par la marque et ajustées : chaque règle a sa raison. Voir docs/bible/technique/05-reprise-bc.md.
import type { Kind, StockUnit } from './types.js';

/** Au-delà de ce délai sans mouvement, un article, un client ou un fournisseur est archivé (réactivable). */
export const ARCHIVE_AFTER_MONTHS = 24;

/** Emplacement d'attente : le stock dont on ne connaît pas le dépôt (pas d'export des écritures ouvertes, ou écart). */
export const STOCK_LOCATION = 'BC-REPRISE';

// ---------------------------------------------------------------- Types d'articles
// La catégorie BC dit presque toujours le type. L'ordre compte : la première règle qui correspond gagne.
export const CATEGORY_KIND: { match: RegExp; kind: Kind; flags?: string[] }[] = [
  { match: /^PF (VISAGE )?COFFRET/, kind: 'kit' },
  { match: /^PF ECHANTILLON/, kind: 'finished', flags: ['sample'] },
  { match: /^PF HOTEL/, kind: 'finished', flags: ['hotel'] },
  { match: /^PF/, kind: 'finished' },
  { match: /^MP VRAC/, kind: 'bulk' },
  { match: /^MP ESSENCE/, kind: 'raw_material' },
  { match: /^MP/, kind: 'packaging' },
  { match: /^OM/, kind: 'marketing' },
  { match: /^FORMATION/, kind: 'service' },
];

/** Sans catégorie BC : on devine par le libellé, et on le signale pour validation. */
export const NAME_KIND: { match: RegExp; kind: Kind }[] = [
  { match: /\b(JUS|VRAC|BIDON|CONCENTRE)\b/, kind: 'bulk' },
  { match: /\b(ESSENCE|HUILE ESSENTIELLE|PARFUM POUR)\b/, kind: 'raw_material' },
  { match: /\b(ETIQ|ETIQUETTE|ETUI|FLACON|TUBE|BOUCHON|POMPE|CAPOT|CARTON|BOITE|FOURREAU|CALE|POT|COUVERCLE|SACHET|LACET|CORDE)/, kind: 'packaging' },
  { match: /\b(COFFRET|TROUSSE|KIT)\b/, kind: 'kit' },
  { match: /\b(FLYER|PLV|AFFICHE|CATALOGUE|PEIGNOIR|BROSSE|PRESENTOIR)/, kind: 'marketing' },
];

/** Nom lisible des familles et catégories BC (le code BC reste le code de la catégorie). */
export const FAMILY_NAMES: Record<string, string> = {
  PF: 'Produits finis', MP: 'Matières et emballages', OM: 'Objets marketing', FORMATION: 'Services',
};
export const CATEGORY_NAMES: Record<string, string> = {
  'MP ETIQ': 'Étiquettes', 'MP ETUIS': 'Étuis', 'MP VRAC': 'Vracs (jus)', 'MP FLACON': 'Flacons', 'MP ESSENCE': 'Essences',
  'MP TUBE': 'Tubes', 'MP BOUCHON': 'Bouchons et pompes', 'MP FOURREAU': 'Fourreaux', 'MP CALLES': 'Cales', 'MP PET': 'Contenants PET',
  'MP BOITES/TROUSSES': 'Boîtes et trousses', 'MP-EMBALLAGE': 'Emballages d\'expédition', 'MP-CONDITIONNEMENT': 'Conditionnement',
  'OM ACCESSOIRES': 'Accessoires', 'OM OFFRES': 'Offres', 'OM AFFICHE': 'Affiches', 'OM FLYERS': 'Flyers', 'OM PLV': 'PLV',
  'OM CATALOGUE': 'Catalogues', OM: 'Objets marketing', PF: 'Produits finis (sans détail)',
  'PF ECHANTILLONS': 'Échantillons', 'PF HOTEL': 'Hôtellerie', 'PF AF': 'Anciennes formules', FORMATION: 'Formations',
  'PF CORPS HUILES': 'Corps · Huiles', 'PF CORPS LAIT': 'Corps · Laits', 'PF CORPS GOMMAGE': 'Corps · Gommages',
  'PF CORPS BEURRE': 'Corps · Beurres', 'PF CORPS EDP': 'Corps · Eaux de parfum', 'PF CORPS CREME DOUCH': 'Corps · Crèmes de douche',
  'PF CORPS BRUME': 'Corps · Brumes', 'PF CORPS SAVON NOIR': 'Corps · Savons noirs', 'PF CORPS CREME MAINS': 'Corps · Crèmes mains',
  'PF CORPS DEODORANT': 'Corps · Déodorants', 'PF CORPS RASSOUL': 'Corps · Rhassoul', 'PF CORPS SHAMPOING': 'Corps · Shampooings',
  'PF CORPS MASQUE': 'Corps · Masques', 'PF CORPS CARAMEL': 'Corps · Caramel à épiler', 'PF COFFRET CORPS': 'Coffrets corps',
  'PF VISAGE CREME': 'Visage · Crèmes', 'PF VISAGE MASQUE': 'Visage · Masques', 'PF VISAGE LOTION': 'Visage · Lotions',
  'PF VISAGE GOMMAGE': 'Visage · Gommages', 'PF VISAGE HUILE': 'Visage · Huiles', 'PF VISAGE COFFRET': 'Coffrets visage',
  'PF HOME BOUGIE': 'Maison · Bougies', 'PF HOME DIFFUSEUR': 'Maison · Diffuseurs',
};

// ---------------------------------------------------------------- Unités
/** Unité de stock BC → unité Formule. Une pièce et une unité sont la même chose. */
export const UOM: Record<string, StockUnit> = { UNITE: 'u', PIECE: 'u', PCS: 'u', KG: 'kg', L: 'l', LITRE: 'l', M: 'm', ML: 'ml', G: 'g', GR: 'g' };

/** Contenance lue dans le libellé ou l'attribut : tout est ramené en ml ou en g. */
export const VOLUME_FACTOR: Record<string, { unit: 'ml' | 'g'; factor: number }> = {
  ML: { unit: 'ml', factor: 1 }, CL: { unit: 'ml', factor: 10 }, L: { unit: 'ml', factor: 1000 },
  G: { unit: 'g', factor: 1 }, GR: { unit: 'g', factor: 1 }, KG: { unit: 'g', factor: 1000 }, MG: { unit: 'g', factor: 0.001 },
};

// ---------------------------------------------------------------- Gammes (attribut « Senteur »)
// Le code avant le tiret devient le nom court de la gamme ; les fautes de BC sont corrigées.
export const RANGE_NAMES: { match: RegExp; name: string }[] = [
  { match: /^UDAIPUR/i, name: 'Udaipur' }, { match: /^AYURVEDIQUE/i, name: 'Ayurvédique' },
  { match: /^FO\b/i, name: 'Fleur d\'oranger' }, { match: /^AMS\b/i, name: 'Ambre Musc Santal' },
  { match: /^TVG\b/i, name: 'Thé vert gingembre' }, { match: /^Alo[eé] V[eé]ra/i, name: 'Aloé véra' },
  { match: /^KDI\b/i, name: 'Monoï des îles' }, { match: /^BALI/i, name: 'Bali' }, { match: /^TAJ PALACE/i, name: 'Taj Palace' },
  { match: /^Ri+tuel du Hammam/i, name: 'Rituel du hammam' }, { match: /^MALAISIE/i, name: 'Malaisie' },
  { match: /^TAHITI/i, name: 'Tahiti' }, { match: /^Bois de Oud/i, name: 'Bois de oud' },
  { match: /^Senteur Loukoum/i, name: 'Loukoum' }, { match: /^Senteur Rose/i, name: 'Rose' },
  { match: /^Santal Ancestral/i, name: 'Santal ancestral' },
  { match: /Rose effet bonne mine/i, name: 'Soin éclat à la rose' }, { match: /poudre de riz/i, name: 'Soin matifiant poudre de riz' },
  { match: /huile d'argan/i, name: 'Soin réparateur argan' }, { match: /or et au champagne/i, name: 'Soin liftant or et champagne' },
  { match: /Prolongateur de bronzage/i, name: 'Prolongateur de bronzage' },
];

/** Attributs oui/non BC → marqueurs Formule. */
export const ATTRIBUTE_FLAGS: Record<string, string> = {
  Dangereux: 'dangerous', Cabine: 'cabin', Visage: 'face', Corps: 'body', Vente: 'sellable',
};

// ---------------------------------------------------------------- Nomenclatures déduites des OF
/** Un composant compté à l'unité consommé à 1,03 par produit = 1 avec 3 % de perte (jusqu'à ce seuil). */
export const BOM_MAX_SCRAP_PCT = 10;
/** Deux OF successifs concordent si chaque quantité varie de moins de ce pourcentage. */
export const BOM_STABLE_PCT = 5;

// ---------------------------------------------------------------- Emplacements
// Codes BC de LSDS : 1 = dépôts propres, 4 = stock chez un fournisseur, 5 = façonniers,
// D/DF = défectueux, V- = dépôts-vente, M- = modèles BC (pas de stock), Z- = emplacements techniques.
export const LOCATION_RULES: { match: RegExp; kind: 'warehouse' | 'subcontractor' | 'consignment' | 'defective' | 'transit' | 'store' | 'virtual' | 'skip'; archive?: string }[] = [
  { match: /^M-/, kind: 'skip' },
  { match: /^(1PRINCIPAL|AX)$/, kind: 'warehouse', archive: 'Ancien logisticien Axelis' },
  { match: /^D1-AXELIS$/, kind: 'defective', archive: 'Ancien logisticien Axelis' },
  { match: /^1TRANSIT$/, kind: 'transit' },
  { match: /^(1INSTITUT|1MO|P-MO)$/, kind: 'store' },
  { match: /^1/, kind: 'warehouse' },
  { match: /^[45]/, kind: 'subcontractor' },
  { match: /^D/, kind: 'defective' },
  { match: /^V-/, kind: 'consignment' },
  { match: /^(Z-|LIT)/, kind: 'virtual' },
];

/** Partenaire d'un emplacement : mots du nom de l'emplacement à retrouver dans le nom du fournisseur. */
export const PARTY_HINTS: Record<string, string> = {
  '1LEROY': 'LE ROY', '1BTOC': 'LE ROY', LITLEROY: 'LE ROY', '1PRINCIPAL': 'AXELIS', AX: 'AXELIS',
};

/** Canal de vente BC (axe analytique 1 des factures) → canal Formule et rôle du tiers. */
export const CHANNELS: Record<string, { channel: string; role: 'customer' | 'distributor' }> = {
  DISTRIBEX: { channel: 'EXPORT', role: 'distributor' }, DISTRIBFR: { channel: 'FRANCE', role: 'customer' },
  VPC: { channel: 'WEB', role: 'customer' }, INSTITUT: { channel: 'INSTITUT', role: 'customer' },
};
