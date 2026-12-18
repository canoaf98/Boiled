import { existsSync, lstatSync, realpathSync, type Stats } from 'node:fs';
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

// Ruta real de cada directorio ya consultado. Un comando pregunta miles de
// veces por las mismas carpetas (200 lambdas × varios archivos): sin esta
// memoria, cada pregunta costaría una llamada al sistema por carpeta.
const realDirs = new Map<string, string>();

/**
 * Ruta REAL de `target`, con los enlaces (symlinks y junctions) ya resueltos.
 * Si `target` todavía no existe, resuelve el antepasado más profundo que sí
 * existe y le añade el resto. Devuelve `undefined` si por el camino hay un
 * enlace roto: no se puede saber adónde apunta.
 */
function realPath(target: string): string | undefined {
  const absolute = path.resolve(target);
  const known = realDirs.get(absolute);
  if (known !== undefined) return known;

  let stat: Stats | undefined;
  try {
    stat = lstatSync(absolute, { throwIfNoEntry: false });
  } catch {
    stat = undefined; // Ruta imposible (p. ej. pasa a través de un archivo): se trata como "no existe".
  }
  if (stat?.isSymbolicLink() === true) {
    try {
      return realpathSync.native(absolute);
    } catch {
      return undefined; // Enlace roto.
    }
  }
  if (stat?.isDirectory() === true) {
    const real = realpathSync.native(absolute);
    realDirs.set(absolute, real);
    return real;
  }
  // Un archivo normal, o algo que todavía no existe: manda la carpeta que lo contiene.
  const parent = path.dirname(absolute);
  if (parent === absolute) return absolute;
  const realParent = realPath(parent);
  return realParent === undefined ? undefined : path.join(realParent, path.basename(absolute));
}

/**
 * ¿Sigue `target` dentro de `root` después de resolver los enlaces del
 * disco? `isInside` solo mira el texto de la ruta; un symlink o junction
 * dentro de la raíz puede apuntar a cualquier otro sitio.
 */
export function isReallyInside(root: string, target: string): boolean {
  if (!isInside(root, target)) return false;
  const realRoot = realPath(root);
  const realTarget = realPath(target);
  return realRoot !== undefined && realTarget !== undefined && isInside(realRoot, realTarget);
}

/**
 * Resuelve `relOrAbs` contra `root` y garantiza que el resultado no se sale
 * de `root`. Es la defensa contra rutas como `../../etc` y contra los
 * enlaces (symlink o junction) que apuntan fuera de la raíz.
 */
export function resolveInside(root: string, relOrAbs: string): string {
  const absolute = path.resolve(root, relOrAbs);
  if (!isInside(root, absolute)) {
    throw new UserError(`La ruta "${toPosix(relOrAbs)}" se sale del directorio de trabajo.`);
  }
  if (!isReallyInside(root, absolute)) {
    throw new UserError(
      `La ruta "${toPosix(relOrAbs)}" pasa por un enlace (symlink o junction) que apunta fuera del directorio de trabajo.`,
      { hint: 'Boiled solo lee y escribe dentro de la raíz del monorepo. Copia la carpeta dentro o quita el enlace.' },
    );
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
