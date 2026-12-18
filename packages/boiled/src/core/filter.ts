import path from 'node:path';
import picomatch from 'picomatch';
import { isInside, relPosix, toPosix } from './paths.ts';

/** Función que dice si una ruta (relativa a la raíz, con `/`) pasa el filtro. */
export type PathFilter = (relPath: string) => boolean;

function matchOne(pattern: string): PathFilter {
  const isMatch = picomatch(pattern, { dot: true });
  const matchesSegments = !pattern.includes('/');
  return (relPath) => {
    if (isMatch(relPath)) return true;
    const segments = relPath.split('/');
    // Un patrón sin "/" se compara con cada segmento: "user-*" encuentra
    // "lambdas/user-create/index.ts" y "*.test.ts" encuentra cualquier prueba.
    if (matchesSegments && segments.some((segment) => isMatch(segment))) return true;
    // Un patrón de directorio incluye todo lo que hay dentro:
    // "lambdas/user-*" encuentra "lambdas/user-create/index.ts".
    for (let end = 1; end < segments.length; end += 1) {
      if (isMatch(segments.slice(0, end).join('/'))) return true;
    }
    return false;
  };
}

export interface FilterOptions {
  /** Raíz del monorepo: permite escribir en `--filter` una ruta absoluta de dentro. */
  root?: string | undefined;
}

/**
 * Deja un patrón de `--filter` en su forma canónica: con `/`, relativo a la
 * raíz, sin `./` delante ni `/` detrás. Así valen las rutas que escribe el
 * autocompletado (`lambdas/user-list/`, `.\lambdas\user-list\`) y las absolutas.
 * La raíz entera (`.`) se convierte en `**`. Conserva el `!` inicial.
 */
export function normalizeFilterPattern(pattern: string, options: FilterOptions = {}): string {
  const trimmed = pattern.trim();
  const negated = trimmed.startsWith('!');
  let body = toPosix(negated ? trimmed.slice(1) : trimmed);
  if (body === '') return '';
  if (options.root !== undefined && path.isAbsolute(body) && isInside(options.root, body)) {
    body = relPosix(options.root, body);
  }
  body = body.replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  if (body === '' || body === '.') body = '**';
  return negated ? `!${body}` : body;
}

/**
 * Compila los valores de `--filter` en una función.
 *
 * Reglas (las rutas son relativas a la raíz y usan `/`):
 * - Sin patrones, todo pasa.
 * - Un patrón pasa si coincide con la ruta completa, con un directorio que la
 *   contiene o (si no lleva `/`) con cualquiera de sus segmentos.
 * - Varios patrones se suman (basta con que coincida uno).
 * - Un patrón que empieza por `!` excluye: `!*.test.ts`.
 * - Da igual escribir `./lambdas/x`, `lambdas/x/` o `lambdas\x\`; con
 *   `options.root` también vale la ruta absoluta.
 *
 * @example
 * const pasa = createFilter(['user-*', '!*.test.ts']);
 * pasa('lambdas/user-create/index.ts');      // true
 * pasa('lambdas/user-create/index.test.ts'); // false
 */
export function createFilter(patterns: readonly string[] = [], options: FilterOptions = {}): PathFilter {
  const cleaned = patterns.map((pattern) => normalizeFilterPattern(pattern, options)).filter((p) => p !== '');
  const include = cleaned.filter((p) => !p.startsWith('!')).map(matchOne);
  const exclude = cleaned.filter((p) => p.startsWith('!')).map((p) => matchOne(p.slice(1)));
  return (relPath) => {
    const normalized = toPosix(relPath).replace(/^\.\//, '');
    if (exclude.some((matches) => matches(normalized))) return false;
    return include.length === 0 || include.some((matches) => matches(normalized));
  };
}

/** Atajo de `createFilter(patterns)(relPath)`. */
export function matchesFilter(relPath: string, patterns: readonly string[] = [], options: FilterOptions = {}): boolean {
  return createFilter(patterns, options)(relPath);
}

/**
 * Los patrones de `--filter` (sin contar los `!excluir`) que no coinciden
 * con ninguna de las rutas dadas. Sirve para avisar de un filtro mal escrito,
 * que de otro modo solo se nota porque "no sale nada".
 */
export function unmatchedFilters(
  patterns: readonly string[],
  relPaths: readonly string[],
  options: FilterOptions = {},
): string[] {
  return patterns.filter((pattern) => {
    const normalized = normalizeFilterPattern(pattern, options);
    if (normalized === '' || normalized.startsWith('!')) return false;
    const matches = createFilter([normalized]);
    return !relPaths.some((relPath) => matches(relPath));
  });
}
