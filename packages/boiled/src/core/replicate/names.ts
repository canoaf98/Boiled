// Generalización de nombres: el nombre propio del ejemplo ("user-create")
// se cambia por marcadores, y en cada destino los marcadores se sustituyen
// por la variante equivalente del nombre de ese destino.
import { splitWords, toCamelCase, toKebabCase, toPascalCase } from '../names.ts';
import type { JsonOp, ReplicaFile, ReplicaStep } from './types.ts';

export interface NameVariants {
  /** `user-create` */
  kebab: string;
  /** `userCreate` */
  camel: string;
  /** `UserCreate` */
  pascal: string;
  /** `user_create` */
  snake: string;
  /** `USER_CREATE` */
  constant: string;
}

export type NameKind = keyof NameVariants;

/** Los marcadores se parecen a lo que producen. Solo estos cinco textos exactos se sustituyen. */
export const NAME_MARKERS: Readonly<Record<NameKind, string>> = {
  kebab: '{{name-kebab}}',
  camel: '{{nameCamel}}',
  pascal: '{{NamePascal}}',
  snake: '{{name_snake}}',
  constant: '{{NAME_CONST}}',
};

/** Las cinco variantes de un nombre, venga escrito como venga. `undefined` si no tiene palabras. */
export function nameVariants(name: string): NameVariants | undefined {
  const words = splitWords(name);
  if (words.length === 0) return undefined;
  return {
    kebab: toKebabCase(name),
    camel: toCamelCase(name),
    pascal: toPascalCase(name),
    snake: words.join('_'),
    constant: words.join('_').toUpperCase(),
  };
}

const ALNUM = /[A-Za-z0-9]/;

/** ¿Puede ser el nombre lo que hay entre `before` y `after`, leído como variante `kind`? */
function fits(kind: NameKind, before: string, after: string): boolean {
  switch (kind) {
    // user-create / user_create / USER_CREATE: sin letra ni número pegado ("superuser-created" no).
    case 'kebab':
    case 'snake':
    case 'constant':
      return !ALNUM.test(before) && !ALNUM.test(after);
    // UserCreate: vale getUserCreate y UserCreateInput, pero no XUserCreate ni UserCreated.
    case 'pascal':
      return !/[A-Z0-9]/.test(before) && !/[a-z0-9]/.test(after);
    // userCreate: vale userCreateInput, pero no myuserCreate ni userCreated.
    case 'camel':
      return !/[A-Za-z0-9_$]/.test(before) && !/[a-z0-9]/.test(after);
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface Generalizer {
  /** Devuelve el texto con marcadores. */
  (text: string): string;
  /** Cuántas apariciones del nombre se han convertido hasta ahora. */
  count(): number;
}

/**
 * Crea la función que cambia las apariciones del nombre por marcadores.
 * Una sola pasada, de la variante más larga a la más corta, para no
 * reemplazar dos veces. Con nombres de una palabra ("badge"), kebab, camel
 * y snake se escriben igual: gana `{{name-kebab}}`, salvo que siga una
 * mayúscula (`badgeCount`), que es camel.
 */
export function createGeneralizer(variants: NameVariants): Generalizer {
  // Para cada texto distinto, las variantes que se escriben así, por orden de preferencia.
  const order: NameKind[] = ['kebab', 'snake', 'constant', 'pascal', 'camel'];
  const kindsOf = new Map<string, NameKind[]>();
  for (const kind of order) {
    const list = kindsOf.get(variants[kind]) ?? [];
    list.push(kind);
    kindsOf.set(variants[kind], list);
  }
  const alternatives = [...kindsOf.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const regex = new RegExp(alternatives.join('|'), 'g');
  let count = 0;

  const generalize = (text: string): string =>
    text.replace(regex, (match: string, offset: number) => {
      const before = text[offset - 1] ?? '';
      const after = text[offset + match.length] ?? '';
      const kinds = kindsOf.get(match) ?? [];
      // "badgeCount": camel antes que kebab.
      const preferred = kinds.includes('camel') && /[A-Z]/.test(after) ? (['camel', ...kinds] as NameKind[]) : kinds;
      const kind = preferred.find((candidate) => fits(candidate, before, after));
      if (kind === undefined) return match;
      count += 1;
      return NAME_MARKERS[kind];
    });
  generalize.count = () => count;
  return generalize;
}

/** Sustituye los marcadores por las variantes del nombre de un destino. */
export function instantiateNames(text: string, variants: NameVariants): string {
  if (!text.includes('{{')) return text;
  let result = text;
  for (const kind of Object.keys(NAME_MARKERS) as NameKind[]) {
    result = result.replaceAll(NAME_MARKERS[kind], variants[kind]);
  }
  return result;
}

/** ¿Contiene el texto algún marcador de nombre o comodín `{{1}}` escrito literalmente? */
export function hasReservedMarker(text: string): boolean {
  return Object.values(NAME_MARKERS).some((marker) => text.includes(marker)) || /\{\{\d+\}\}/.test(text);
}

/** Aplica `fn` a todos los textos de un valor JSON (claves incluidas). */
export function mapStrings(value: unknown, fn: (text: string) => string): unknown {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, fn));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [fn(key), mapStrings(item, fn)]));
  }
  return value;
}

function mapList(list: string[] | undefined, fn: (text: string) => string): string[] | undefined {
  return list?.map(fn);
}

/** Quita las propiedades `undefined`, para que el objeto quede como lo escribiría una persona. */
function clean<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] === undefined) delete value[key];
  }
  return value;
}

function mapStep(step: ReplicaStep, fn: (text: string) => string): ReplicaStep {
  if (step.kind === 'import') {
    return clean({
      ...step,
      module: fn(step.module),
      named: mapList(step.named, fn),
      default: step.default === undefined ? undefined : fn(step.default),
    }) as ReplicaStep;
  }
  const mapped: Record<string, unknown> = { ...step };
  for (const key of ['put', 'find', 'before', 'after', 'needs'] as const) {
    const list = (step as unknown as Record<string, unknown>)[key];
    if (Array.isArray(list)) mapped[key] = list.map((line) => (typeof line === 'string' ? fn(line) : line));
  }
  if (step.kind === 'insert' && step.in !== undefined) mapped['in'] = fn(step.in);
  return mapped as unknown as ReplicaStep;
}

function mapJsonOp(op: JsonOp, fn: (text: string) => string): JsonOp {
  const path = op.path.map(fn);
  switch (op.op) {
    case 'set':
      return clean({
        ...op,
        path,
        value: mapStrings(op.value, fn),
        ...('was' in op ? { was: mapStrings(op.was, fn) } : {}),
        afterKey: op.afterKey === undefined ? undefined : fn(op.afterKey),
      }) as JsonOp;
    case 'delete':
      return { ...op, path, ...('was' in op ? { was: mapStrings(op.was, fn) } : {}) };
    case 'add-item':
    case 'remove-item':
      return { ...op, path, item: mapStrings(op.item, fn) };
  }
}

/**
 * Aplica `fn` a todos los textos "de contenido" del cambio de un archivo
 * (líneas, anclas, valores JSON…). No toca `example`, `targets` ni `indent`.
 * Sirve tanto para generalizar (al aprender) como para instanciar (al aplicar).
 */
export function mapReplicaFile(file: ReplicaFile, fn: (text: string) => string): ReplicaFile {
  const mapped: ReplicaFile = { ...file };
  if (file.steps !== undefined) mapped.steps = file.steps.map((step) => mapStep(step, fn));
  if (file.json !== undefined) mapped.json = file.json.map((op) => mapJsonOp(op, fn));
  if (file.create !== undefined) mapped.create = file.create.map(fn);
  return mapped;
}
