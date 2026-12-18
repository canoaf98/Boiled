import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const fromRoot = (relPath: string): string => fileURLToPath(new URL(relPath, import.meta.url));

// Carpetas del monorepo que contienen pruebas.
const AREAS = ['packages', 'lambdas', 'webs', 'codemods'];

export default defineConfig({
  resolve: {
    // Los paquetes internos se resuelven a su código fuente: no hace falta
    // compilar ni reinstalar para probar una lambda recién creada.
    alias: {
      '@boiled/shared': fromRoot('./packages/shared/src/index.ts'),
      '@boiled/cli': fromRoot('./packages/boiled/src/index.ts'),
    },
  },
  test: {
    // Si todavía no hay pruebas de algún tipo (p. ej. ninguna web), no es un error.
    passWithNoTests: true,
    projects: [
      {
        // Pruebas de Node: lambdas, paquetes y el propio CLI (*.test.ts).
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: AREAS.map((area) => `${area}/**/*.test.ts`),
          exclude: ['**/node_modules/**', '**/dist/**'],
        },
      },
      {
        // Pruebas de React: componentes y webs (*.test.tsx) en un DOM simulado.
        extends: true,
        plugins: [react()],
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: AREAS.map((area) => `${area}/**/*.test.tsx`),
          exclude: ['**/node_modules/**', '**/dist/**'],
          setupFiles: [fromRoot('./vitest.setup.ts')],
        },
      },
    ],
  },
});
