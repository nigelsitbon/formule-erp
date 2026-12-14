import { defineConfig } from 'vitest/config';

// Les fichiers de test partagent une base et la remettent à zéro : on les exécute l'un après l'autre.
export default defineConfig({ test: { fileParallelism: false } });
