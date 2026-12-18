import picomatch from 'picomatch';
import { toPosix } from './paths.ts';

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

/**
 * Compila los valores de `--filter` en una función.
 *
 * Reglas (las rutas son relativas a la raíz y usan `/`):
 * - Sin patrones, todo pasa.
 * - Un patrón pasa si coincide con la ruta completa, con un directorio que la
 *   contiene o (si no lleva `/`) con cualquiera de sus segmentos.
 * - Varios patrones se suman (basta con que coincida uno).
 * - Un patrón que empieza por `!` excluye: `!*.test.ts`.
 *
 * @example
 * const pasa = createFilter(['user-*', '!*.test.ts']);
 * pasa('lambdas/user-create/index.ts');      // true
 * pasa('lambdas/user-create/index.test.ts'); // false
 */
export function createFilter(patterns: readonly string[] = []): PathFilter {
  const cleaned = patterns.map((pattern) => toPosix(pattern.trim())).filter((p) => p !== '');
  const include = cleaned.filter((p) => !p.startsWith('!')).map(matchOne);
  const exclude = cleaned.filter((p) => p.startsWith('!')).map((p) => matchOne(p.slice(1)));
  return (relPath) => {
    const normalized = toPosix(relPath).replace(/^\.\//, '');
    if (exclude.some((matches) => matches(normalized))) return false;
    return include.length === 0 || include.some((matches) => matches(normalized));
  };
}

/** Atajo de `createFilter(patterns)(relPath)`. */
export function matchesFilter(relPath: string, patterns: readonly string[] = []): boolean {
  return createFilter(patterns)(relPath);
}
