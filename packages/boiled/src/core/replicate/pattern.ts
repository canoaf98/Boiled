// Patrón de nombre de archivo de una réplica: se deduce de la ruta del
// ejemplo (qué segmentos varían entre hermanos) y se expande a los destinos.
import { UserError } from '../errors.ts';

/** Marca, dentro de `targets`, el segmento que da nombre a cada destino. */
export const NAME_SLOT = '{name}';

export interface TargetMatch {
  /** Ruta del destino, relativa a la raíz y con `/`. */
  file: string;
  /** Valor de `{name}` en ese destino, si el patrón lo lleva. */
  name: string | undefined;
  /** Identifica al destino entre varios archivos de la misma réplica (todo lo que varía en la ruta). */
  key: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const WILD = /\{name\}|\*|\?/;

export function hasWildcard(pattern: string): boolean {
  return WILD.test(pattern);
}

/** Convierte un tramo de patrón (uno o varios segmentos) en el cuerpo de una expresión regular. */
function segmentsToRegex(segments: readonly string[], state: { named: boolean }): string {
  let source = '';
  segments.forEach((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === '**') {
      source += last ? '.*' : '(?:[^/]+/)*';
      return;
    }
    for (const part of segment.split(/(\{name\}|\*|\?)/)) {
      if (part === NAME_SLOT) {
        source += state.named ? '\\k<name>' : '(?<name>[^/]+?)';
        state.named = true;
      } else if (part === '*') {
        source += '([^/]*?)';
      } else if (part === '?') {
        source += '[^/]';
      } else {
        source += escapeRegExp(part);
      }
    }
    if (!last) source += '/';
  });
  return source;
}

function toMatch(file: string, match: RegExpExecArray): TargetMatch {
  const name = match.groups?.['name'];
  return { file, name, key: match.slice(1).join('\u0000') };
}

/** Quita `./` inicial y barras de Windows o repetidas de un patrón escrito a mano. */
export function normalizeTargets(targets: string): string {
  return targets.trim().replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/\/+/g, '/').replace(/\/$/, '');
}

/** ¿Lleva el texto saltos de línea, tabuladores u otros caracteres de control? En una ruta o una referencia de git nunca son intencionados. */
export function hasControlChars(text: string): boolean {
  return /[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(text);
}

/**
 * Por qué un patrón de destinos no vale, o `undefined` si vale. Los destinos
 * están siempre DENTRO del monorepo: ni rutas absolutas ni "..".
 */
export function unsafeTargetsReason(targets: string): string | undefined {
  const pattern = targets.trim().replaceAll('\\', '/');
  if (pattern === '') return 'está vacío';
  if (hasControlChars(targets)) return 'lleva un salto de línea u otro carácter de control';
  if (pattern.startsWith('/') || /^[A-Za-z]:/.test(pattern) || pattern.startsWith('~')) {
    return 'es una ruta absoluta; debe ser relativa a la raíz del monorepo';
  }
  if (pattern.split('/').includes('..')) return 'sale de la raíz del monorepo con ".."';
  return undefined;
}

/**
 * Los archivos (de `all`) que casan con `targets`. Con `create`, los
 * destinos son archivos que quizá no existen: se buscan los DIRECTORIOS que
 * casan con el patrón hasta su último comodín y se les añade el resto.
 */
export function expandTargets(targets: string, all: readonly string[], options: { create?: boolean } = {}): TargetMatch[] {
  const unsafe = unsafeTargetsReason(targets);
  if (unsafe !== undefined) throw new UserError(`El patrón de destinos "${targets}" no vale: ${unsafe}.`);
  const segments = normalizeTargets(targets).split('/');
  const found: TargetMatch[] = [];

  if (options.create !== true) {
    const regex = new RegExp(`^${segmentsToRegex(segments, { named: false })}$`, 'u');
    for (const file of all) {
      const match = regex.exec(file);
      if (match !== null) found.push(toMatch(file, match));
    }
    return found;
  }

  // Archivo nuevo: el patrón se parte en "directorio con comodines" + "resto literal".
  let lastWild = -1;
  segments.slice(0, -1).forEach((segment, index) => {
    if (segment === '**' || WILD.test(segment)) lastWild = index;
  });
  const tail = segments.slice(lastWild + 1);
  if (tail.some((segment) => segment.includes('*') || segment.includes('?'))) {
    throw new UserError(`El patrón "${targets}" no vale para un archivo nuevo: el nombre del archivo no puede llevar "*".`, {
      hint: `Ejemplo válido: lambdas/${NAME_SLOT}/README.md`,
    });
  }
  if (lastWild === -1) {
    if (tail.some((segment) => segment.includes(NAME_SLOT))) {
      throw new UserError(`El patrón "${targets}" usa ${NAME_SLOT} en el archivo pero no en ningún directorio.`);
    }
    return [{ file: tail.join('/'), name: undefined, key: '' }];
  }
  const dirs = new Set<string>();
  for (const file of all) {
    const parts = file.split('/');
    for (let end = 1; end < parts.length; end += 1) dirs.add(parts.slice(0, end).join('/'));
  }
  const regex = new RegExp(`^${segmentsToRegex(segments.slice(0, lastWild + 1), { named: false })}$`, 'u');
  for (const dir of [...dirs].sort((a, b) => a.localeCompare(b, 'en'))) {
    const match = regex.exec(dir);
    if (match === null) continue;
    const name = match.groups?.['name'];
    if (name === undefined && tail.some((segment) => segment.includes(NAME_SLOT))) {
      throw new UserError(`El patrón "${targets}" usa ${NAME_SLOT} en el archivo pero no en ningún directorio.`);
    }
    const rest = tail.join('/').replaceAll(NAME_SLOT, name ?? '');
    found.push({ ...toMatch(`${dir}/${rest}`, match), file: `${dir}/${rest}` });
  }
  return found;
}

export interface InferredTargets {
  /** Patrón con `{name}` y `*`. */
  targets: string;
  /** Nombre del ejemplo: el valor de `{name}` en su ruta. */
  name: string;
}

/** ¿El nombre de archivo empieza por el nombre del directorio (`Badge/Badge.test.tsx`)? */
function linkedBase(base: string, dir: string): string | undefined {
  if (base === dir) return NAME_SLOT;
  return base.startsWith(`${dir}.`) ? NAME_SLOT + base.slice(dir.length) : undefined;
}

/**
 * Deduce el patrón de la ruta del ejemplo. Un segmento de directorio "varía"
 * si, al soltarlo (dejando el resto de la ruta igual), aparecen OTROS valores
 * en esa posición. El más profundo que varía es `{name}`; los demás, `*`.
 * Si el nombre del archivo empieza por el del directorio (`Card/Card.tsx`),
 * los dos varían juntos. Devuelve `undefined` si el ejemplo no tiene hermanos.
 */
export function inferTargets(example: string, all: readonly string[]): InferredTargets | undefined {
  const segments = example.split('/');
  const base = segments.at(-1) ?? '';
  const dirs = segments.slice(0, -1);

  const varies = (index: number, linked: boolean): boolean => {
    const probe = [...segments];
    probe[index] = NAME_SLOT;
    if (linked) {
      const link = linkedBase(base, dirs[index] ?? '');
      if (link === undefined) return false;
      probe[probe.length - 1] = link;
    }
    return expandTargets(probe.join('/'), all).some((match) => match.file !== example);
  };

  let nameIndex = -1;
  let nameLinked = false;
  const open: boolean[] = [];
  dirs.forEach((_, index) => {
    const linked = varies(index, true);
    const plain = varies(index, false);
    open[index] = plain;
    if (linked || plain) {
      nameIndex = index;
      nameLinked = linked;
    }
  });
  if (nameIndex === -1) return undefined;

  const pattern = dirs.map((segment, index) => (index === nameIndex ? NAME_SLOT : open[index] === true ? '*' : segment));
  const name = dirs[nameIndex] ?? '';
  pattern.push(nameLinked ? (linkedBase(base, name) ?? base) : base);
  return { targets: pattern.join('/'), name };
}

function dirname(file: string): string {
  const cut = file.lastIndexOf('/');
  return cut === -1 ? '' : file.slice(0, cut);
}

/**
 * Patrón para un archivo NUEVO: ningún hermano lo tiene todavía, así que se
 * toma prestado el patrón de un archivo vecino (del mismo directorio, o del
 * primero hacia arriba que tenga vecinos) que sí existe en los hermanos.
 */
export function inferCreateTargets(example: string, all: readonly string[]): InferredTargets | undefined {
  let dir = dirname(example);
  let rest = example.slice(dir === '' ? 0 : dir.length + 1);
  while (dir !== '') {
    let best: { inferred: InferredTargets; count: number } | undefined;
    for (const neighbor of all) {
      if (neighbor === example || dirname(neighbor) !== dir) continue;
      const inferred = inferTargets(neighbor, all);
      if (inferred === undefined) continue;
      const count = expandTargets(inferred.targets, all).length;
      if (best === undefined || count > best.count) best = { inferred, count };
    }
    if (best !== undefined) {
      const { targets, name } = best.inferred;
      const linked = rest.includes('/') ? undefined : linkedBase(rest, name);
      return { targets: `${dirname(targets)}/${linked ?? rest}`, name };
    }
    const parent = dirname(dir);
    rest = `${dir.slice(parent === '' ? 0 : parent.length + 1)}/${rest}`;
    dir = parent;
  }
  return undefined;
}

/**
 * Convierte el glob de `--to` en un patrón con `{name}`: si tiene los mismos
 * segmentos que la ruta del ejemplo, el `*` de directorio más profundo pasa a
 * ser `{name}`. Devuelve el patrón y el nombre del ejemplo (si se pudo alinear).
 */
export function alignTargets(to: string, example: string): { targets: string; name: string | undefined } {
  const pattern = normalizeTargets(to);
  const toSegments = pattern.split('/');
  const exampleSegments = example.split('/');
  const sameShape = toSegments.length === exampleSegments.length && !toSegments.includes('**');

  if (pattern.includes(NAME_SLOT)) {
    // El nombre del ejemplo es lo que {name} vale EN SU RUTA: con "lambdas/order-{name}/index.ts",
    // el de lambdas/order-create/index.ts es "create". Si el ejemplo no casa con el patrón, no se sabe.
    const own = new RegExp(`^${segmentsToRegex(toSegments, { named: false })}$`, 'u').exec(example);
    if (own?.groups?.['name'] !== undefined) return { targets: pattern, name: own.groups['name'] };
    // Otra carpeta con la misma forma ("servicios/{name}/index.ts"): el nombre está en la misma posición.
    const index = toSegments.findIndex((segment) => segment === NAME_SLOT);
    return { targets: pattern, name: sameShape && index !== -1 && index < toSegments.length - 1 ? exampleSegments[index] : undefined };
  }
  if (!sameShape) return { targets: pattern, name: undefined };

  let index = -1;
  toSegments.slice(0, -1).forEach((segment, position) => {
    if (segment === '*') index = position;
  });
  if (index === -1) return { targets: pattern, name: undefined };
  const name = exampleSegments[index] ?? '';
  toSegments[index] = NAME_SLOT;
  // Card/Card.tsx con --to ".../*/*.tsx": el nombre del archivo varía con el directorio.
  const base = toSegments.at(-1) ?? '';
  const exampleBase = exampleSegments.at(-1) ?? '';
  if (base.startsWith('*') && linkedBase(exampleBase, name) !== undefined && !base.slice(1).includes('*')) {
    toSegments[toSegments.length - 1] = NAME_SLOT + base.slice(1);
  }
  return { targets: toSegments.join('/'), name };
}

// El glob de `--filter` que acota lo mismo que un `--to` parcial: de "lambdas/order-*/index.ts"
// sale "order-*" (el segmento de directorio más profundo que mezcla texto y comodín).
// `undefined` si no hay ninguno.
export function partialSegment(to: string): string | undefined {
  const dirs = normalizeTargets(to).split('/').slice(0, -1);
  return dirs.findLast((segment) => segment !== '*' && segment !== '**' && segment !== NAME_SLOT && WILD.test(segment))?.replaceAll(NAME_SLOT, '*');
}

/** El patrón tal y como lo escribiría una persona en la terminal: `{name}` → `*`. */
export function displayTargets(targets: string): string {
  return targets.replaceAll(NAME_SLOT, '*');
}
