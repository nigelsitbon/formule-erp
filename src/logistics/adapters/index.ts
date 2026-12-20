import type { LogisticsAdapter } from '../format.js';
import { bcFtp } from './bc-ftp.js';
import { leroy } from './leroy.js';

// Les traducteurs disponibles. Un nouveau logisticien = un fichier ici, sur le modèle de bc-ftp.ts.
export const ADAPTERS: Record<string, LogisticsAdapter> = { [leroy.id]: leroy, [bcFtp.id]: bcFtp };

export function adapterFor(id: string): LogisticsAdapter {
  const a = ADAPTERS[id];
  if (!a) throw new Error(`Traducteur inconnu : ${id}`);
  return a;
}
