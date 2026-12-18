// Plantilla de `boiled new codemod`: un codemod propio, comentado y listo
// para `boiled mod run`. El texto sale de example.ts, que es código real.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type BoiledConfig, type TemplateFile, toLf } from '../../core/index.ts';

/** Línea de example.ts a partir de la cual empieza lo que se copia. */
const START_MARK = '// --- aquí empieza lo que se copia ---\n';

/** Texto de la plantilla sin su cabecera interna y con saltos LF. */
export function readCodemodExample(): string {
  const source = toLf(readFileSync(fileURLToPath(new URL('./example.ts', import.meta.url)), 'utf8'));
  const start = source.indexOf(START_MARK);
  if (start === -1) throw new Error('La plantilla templates/codemod/example.ts perdió su marca de inicio.');
  return source.slice(start + START_MARK.length);
}

/**
 * Archivo de un codemod propio: `<codemodsDir>/<nombre>.ts`.
 * `name` va en kebab-case, ya validado.
 */
export function customCodemodTemplate(config: BoiledConfig, name: string): TemplateFile[] {
  const path = `${config.codemodsDir}/${name}.ts`;
  const content = readCodemodExample()
    .replaceAll('codemods/example-codemod.ts', () => path)
    .replaceAll('example-codemod', () => name)
    .replaceAll("'@boiled/cli'", () => `'${config.scope}/cli'`);
  return [{ path, content }];
}
