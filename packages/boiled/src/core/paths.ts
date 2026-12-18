import { existsSync } from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.ts';

/** Archivo que marca la raíz de un monorepo. */
export const ROOT_MARKER = 'lerna.json';

/** Convierte separadores de Windows (`\`) en `/`. Toda la salida del CLI usa `/`. */
export function toPosix(filePath: string): string {
  return filePath.replaceAll('\\', '/');
}

/** Ruta de `to` relativa a `from`, siempre con `/`. */
export function relPosix(from: string, to: string): string {
  return toPosix(path.relative(from, to));
}

/** ¿Está `target` dentro de `root` (o es el propio `root`)? */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resuelve `relOrAbs` contra `root` y garantiza que el resultado no se sale
 * de `root`. Es la defensa contra rutas como `../../etc`.
 */
export function resolveInside(root: string, relOrAbs: string): string {
  const absolute = path.resolve(root, relOrAbs);
  if (!isInside(root, absolute)) {
    throw new UserError(`La ruta "${toPosix(relOrAbs)}" se sale del directorio de trabajo.`);
  }
  return absolute;
}

/**
 * Busca la raíz del monorepo: sube desde `startDir` hasta encontrar `lerna.json`.
 * Devuelve `undefined` si no hay ninguna.
 */
export function findRoot(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(current, ROOT_MARKER))) return current;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}
