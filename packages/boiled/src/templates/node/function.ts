// Plantilla de `boiled new function`: una función exportada y tipada,
// con su prueba al lado, lista para rellenar a mano.
import type { TemplateFile } from '../../core/index.ts';

/**
 * Archivos de una función de Node: `<dir>/<nombre>.ts` y `<dir>/<nombre>.test.ts`.
 * `dir` es relativo a la raíz y `name` va en camelCase, ya validado.
 */
export function nodeFunctionTemplate(dir: string, name: string): TemplateFile[] {
  const source = `/**
 * TODO: describe en una frase qué hace ${name}.
 *
 * @example
 * ${name}('hola'); // 'hola'
 */
export function ${name}(input: string): string {
  // TODO: cambia los tipos de la entrada y de la salida por los reales.
  // TODO: escribe aquí la lógica. De momento devuelve la entrada tal cual.
  return input;
}
`;

  const test = `import { describe, expect, it } from 'vitest';
import { ${name} } from './${name}.ts';

describe('${name}', () => {
  it('devuelve la entrada tal cual', () => {
    expect(${name}('hola')).toBe('hola');
  });

  // TODO: sustituye la prueba de arriba y describe aquí el resto de casos.
  it.todo('cubre un caso límite');
});
`;

  return [
    { path: `${dir}/${name}.ts`, content: source },
    { path: `${dir}/${name}.test.ts`, content: test },
  ];
}

/** Línea que reexporta la función desde un barril (`index.ts`). */
export function barrelExportLine(name: string, extension = '.ts', quote = `'`): string {
  return `export { ${name} } from ${quote}./${name}${extension}${quote};`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Añade al barril el export de `name`, imitando el estilo que ya tenga
 * (comillas y extensión de los imports). Si ya exporta desde `./<name>`,
 * devuelve el texto sin tocar: por eso es idempotente.
 * Espera el texto con saltos LF.
 */
export function addBarrelExport(barrel: string, name: string): string {
  const already = new RegExp(`from\\s+['"]\\./${escapeRegExp(name)}(\\.[cm]?[jt]s)?['"]`);
  if (already.test(barrel)) return barrel;

  // Se copia el estilo del primer import/export relativo que haya en el barril.
  const sample = /from\s+(['"])\.\/[^'"]*?(\.[cm]?[jt]s)?\1/.exec(barrel);
  const line = barrelExportLine(name, sample === null ? '.ts' : (sample[2] ?? ''), sample?.[1] ?? `'`);

  const body = barrel.trimEnd();
  return body === '' ? `${line}\n` : `${body}\n${line}\n`;
}
