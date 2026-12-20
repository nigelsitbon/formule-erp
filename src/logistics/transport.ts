import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { decodeFile } from './format.js';

// Comment les fichiers vont et viennent entre l'ERP et le dépôt. Le traducteur ne sait rien du transport, et inversement.
//
//   manual  aucun échange automatique : les fichiers retour sont déposés à l'écran (ou par l'API), les fichiers aller
//           se téléchargent. Utile pour démarrer, tester, ou en secours si le serveur du logisticien est en panne.
//   folder  un dossier (monté ou partagé) avec trois sous-dossiers : aller, retour, archive.
//   sftp    le serveur SFTP du logisticien. Le mot de passe est lu dans la variable d'environnement nommée par secret_ref,
//           jamais en base. Pas encore branché : il faut les accès du logisticien pour le tester.

export const transportSettings = z.object({
  outDir: z.string().min(1).max(300).optional(),
  inDir: z.string().min(1).max(300).optional(),
  archiveDir: z.string().min(1).max(300).optional(),
  host: z.string().max(200).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  user: z.string().max(100).optional(),
}).strict();
export type TransportSettings = z.infer<typeof transportSettings>;

export interface Transport {
  automatic: boolean;
  put(fileName: string, content: string): Promise<void>;
  list(): Promise<string[]>;
  get(fileName: string): Promise<string>;
  archive(fileName: string): Promise<void>;
}

// Un nom de fichier venu de l'extérieur ne doit jamais sortir de son dossier.
export function safeName(name: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/.test(name)) throw new Error(`Nom de fichier refusé : ${name}`);
  return name;
}

function folder(s: TransportSettings): Transport {
  if (!s.outDir || !s.inDir || !s.archiveDir) throw new Error('Transport dossier : outDir, inDir et archiveDir sont obligatoires');
  const { outDir, inDir, archiveDir } = s;
  return {
    automatic: true,
    async put(name, content) {
      await mkdir(outDir, { recursive: true });
      const tmp = path.join(outDir, `.${safeName(name)}.tmp`);
      await writeFile(tmp, content, 'utf8');
      await rename(tmp, path.join(outDir, name));   // le dépôt ne voit jamais un fichier à moitié écrit
    },
    async list() {
      await mkdir(inDir, { recursive: true });
      return (await readdir(inDir, { withFileTypes: true })).filter((f) => f.isFile() && !f.name.startsWith('.')).map((f) => f.name).sort();
    },
    get: async (name) => decodeFile(await readFile(path.join(inDir, safeName(name)))),
    async archive(name) {
      await mkdir(archiveDir, { recursive: true });
      await rename(path.join(inDir, safeName(name)), path.join(archiveDir, `${new Date().toISOString().slice(0, 10)}_${name}`));
    },
  };
}

const manual: Transport = {
  automatic: false,
  async put() { /* le fichier reste à télécharger à l'écran */ },
  async list() { return []; },
  async get(name) { throw new Error(`Transport manuel : ${name} doit être déposé à l'écran`); },
  async archive() { /* rien */ },
};

export function transportFor(kind: string, settings: unknown, _secretRef: string | null): Transport {
  const s = transportSettings.parse(settings ?? {});
  if (kind === 'manual') return manual;
  if (kind === 'folder') return folder(s);
  if (kind === 'sftp') throw new Error("Transport SFTP pas encore branché : il faut l'adresse et un accès de test du logisticien");
  throw new Error(`Transport inconnu : ${kind}`);
}
