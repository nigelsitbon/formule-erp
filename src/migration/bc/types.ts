// Données brutes lues dans Business Central (via le miroir BC Explorer ou, plus tard, l'API BC).
// Les noms suivent BC : une autre source n'a qu'à remplir ces mêmes formes pour réutiliser le nettoyage.

export interface RawItem {
  number: string;               // AR000415
  name: string;
  category: string;             // itemCategoryCode, ex. « PF COFFRET CORPS »
  uom: string;                  // unité de base BC : UNITE, PIECE, KG, L, M, ML
  type: string;                 // Inventory, Service, Non_x002D_Inventory
  blocked: boolean;
  gtin: string;
  inventory: number;            // stock total BC, tous dépôts
  unitPrice: number;
  unitCost: number;
  lastMove: string | null;      // date ISO du dernier mouvement de stock
  attributes: Record<string, string>;   // Senteur, Contenance, Dangereux…
}

/** Une ligne d'OF : ce qu'un OF a produit et ce qu'il a consommé. rank 1 = OF le plus récent de l'article. */
export interface RawOfLine {
  of: string;
  rank: number;
  outputItem: string;
  outputQty: number;
  postedOn: string;
  component: string;
  consumed: number;             // quantité consommée, positive, dans l'unité de base du composant
}

export interface RawLocation { code: string; name: string; city: string | null }

export interface RawVendor {
  number: string; name: string; country: string | null; email: string | null; blocked: boolean;
  lastActivity: string | null;  // dernière écriture fournisseur
}

export interface RawCustomer {
  number: string; name: string; country: string | null; email: string | null; blocked: boolean;
  lastInvoice: string | null;
  channel: string | null;       // canal le plus fréquent de ses factures : DISTRIBEX, DISTRIBFR, VPC
  revenue24m: number;
}

/** Une écriture article encore ouverte (page BC « Écritures article », filtre Ouvert = Oui) : où est le stock et de quel lot. */
export interface RawOpenEntry {
  item: string;
  location: string;             // code magasin BC
  lot: string | null;
  qty: number;                  // quantité restante
  expires: string | null;       // date d'expiration ISO, si la colonne est exportée
  lotDate: string | null;       // « Date premier lot » BC
}

/** Nomenclatures de production BC (classeur Excel) : lignes par n° de nomenclature et lien article → nomenclature. */
export interface RawBcBoms {
  lines: { bom: string; line: number; component: string; qtyPer: number; unit: string; scrapPct: number }[];
  links: { item: string; bom: string }[];
}

export interface RawDataset {
  extractedAt: string;          // date de l'extraction, base du calcul d'archivage
  bcBoms?: RawBcBoms;           // nomenclatures BC réelles ; sans elles, les nomenclatures sont déduites des OF
  openEntries?: RawOpenEntry[]; // export Excel des écritures ouvertes ; sans lui, le stock va sur un emplacement d'attente
  items: RawItem[];
  ofLines: RawOfLine[];
  locations: RawLocation[];
  vendors: RawVendor[];
  customers: RawCustomer[];
}

// ---------------------------------------------------------------- Après nettoyage

export type Kind = 'finished' | 'kit' | 'bulk' | 'raw_material' | 'packaging' | 'marketing' | 'service';
export type StockUnit = 'u' | 'kg' | 'l' | 'm' | 'ml' | 'g';

export interface Issue {
  entity: 'article' | 'nomenclature' | 'client' | 'fournisseur' | 'emplacement' | 'stock';
  ref: string;
  code: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface CleanCategory { code: string; name: string; family: string }

export interface CleanItem {
  legacyRef: string;
  name: string;
  kind: Kind;
  category: string | null;
  unit: StockUnit;
  volume: number | null;
  volumeUnit: 'ml' | 'g' | null;
  ean: string | null;
  printedEan: string | null;
  range: string | null;
  flags: string[];
  unitCost: number | null;
  listPrice: number | null;
  stock: number;
  lotTracked: boolean;
  archived: boolean;
  archiveReason: string | null;
}

export interface CleanBomLine { component: string; qty: number; unit: StockUnit; scrapPct: number }
export interface CleanBom {
  product: string;
  lines: CleanBomLine[];
  processingCost: number;       // façon : services consommés par l'OF (ex. « FABRICATION CR »), ramenés à l'unité
  source: string;
  confidence: 'sure' | 'probable' | 'to_check';
}

export interface CleanParty {
  code: string; name: string; roles: string[]; country: string | null; email: string | null;
  channel: string | null; archived: boolean; archiveReason: string | null;
}

export interface CleanLocation {
  code: string; name: string; kind: 'warehouse' | 'subcontractor' | 'consignment' | 'defective' | 'transit' | 'store' | 'virtual';
  party: string | null; archived: boolean; archiveReason: string | null;
}

export interface Excluded { entity: Issue['entity']; ref: string; reason: string }

/** Stock d'un article dans un emplacement, pour un lot (ou sans lot). */
export interface CleanStockLine { item: string; location: string; lot: string | null; qty: number; expires: string | null; lotDate: string | null }

export interface CleanDataset {
  categories: CleanCategory[];
  items: CleanItem[];
  stock: CleanStockLine[];
  boms: CleanBom[];
  parties: CleanParty[];
  locations: CleanLocation[];
  excluded: Excluded[];
  issues: Issue[];
}
