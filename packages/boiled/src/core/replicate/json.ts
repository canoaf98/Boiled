// Réplica de cambios en archivos JSON (package.json, tsconfig.json…): se
// aprende qué CLAVES cambiaron y se fijan o borran; nunca se pega texto.
import { isRecord } from '../fs.ts';
import type { FileOutcome, JsonOp } from './types.ts';

/** Claves que nunca se aceptan en una ruta: tocarían el prototipo del objeto. */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function isPrimitive(value: unknown): boolean {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/** Igualdad de valores JSON sin que importe el orden de las claves. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]));
  }
  return a === b;
}

/** Cambios de una lista de valores simples como altas y bajas, si el orden del resto no cambia. */
function diffList(before: readonly unknown[], after: readonly unknown[], path: string[]): JsonOp[] | undefined {
  if (!before.every(isPrimitive) || !after.every(isPrimitive)) return undefined;
  if (new Set(before).size !== before.length || new Set(after).size !== after.length) return undefined;
  const kept = before.filter((item) => after.includes(item));
  const stillThere = after.filter((item) => before.includes(item));
  if (!sameJson(kept, stillThere)) return undefined; // Se reordenó: se fija la lista entera.
  const added = after.filter((item) => !before.includes(item));
  // Las altas deben quedar al final; si no, tampoco es una simple alta.
  if (!sameJson(after, [...kept, ...added])) return undefined;
  return [
    ...before.filter((item) => !after.includes(item)).map((item): JsonOp => ({ op: 'remove-item', path, item })),
    ...added.map((item): JsonOp => ({ op: 'add-item', path, item })),
  ];
}

/**
 * Compara dos objetos JSON y devuelve las operaciones por clave que llevan
 * de uno a otro. Los objetos se recorren; las listas de valores simples se
 * comparan elemento a elemento; cualquier otro valor se fija entero.
 */
export function learnJson(before: Record<string, unknown>, after: Record<string, unknown>, path: string[] = []): JsonOp[] {
  const ops: JsonOp[] = [];
  let previous: string | undefined;
  for (const [key, value] of Object.entries(after)) {
    const here = [...path, key];
    if (!Object.hasOwn(before, key)) {
      ops.push({ op: 'set', path: here, value, isNew: true, ...(previous === undefined ? {} : { afterKey: previous }) });
    } else {
      const old = before[key];
      if (isRecord(old) && isRecord(value)) {
        ops.push(...learnJson(old, value, here));
      } else if (!sameJson(old, value)) {
        const list = Array.isArray(old) && Array.isArray(value) ? diffList(old, value, here) : undefined;
        ops.push(...(list ?? [{ op: 'set', path: here, value, was: old } satisfies JsonOp]));
      }
    }
    previous = key;
  }
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) ops.push({ op: 'delete', path: [...path, key], was: before[key] });
  }
  return ops;
}

/** Sangría del archivo: la de su primera línea sangrada. Por defecto, 2 espacios. */
function detectIndent(text: string): string {
  return /^([ \t]+)\S/m.exec(text)?.[1] ?? '  ';
}

/** ¿Escribe el archivo sus listas cortas en una sola línea (`["a", "b"]`)? */
function usesInlineLists(text: string): boolean {
  return /\[[ \t]*[^\s[\]{}][^[\]{}\n]*\]/.test(text);
}

/** Como `JSON.stringify(valor, null, sangría)`, pero puede dejar en una línea las listas de valores simples. */
export function stringifyJson(value: unknown, indent: string, inlineLists: boolean, depth = 0): string {
  const pad = indent.repeat(depth + 1);
  const close = indent.repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (inlineLists && value.every(isPrimitive)) return `[${value.map((item) => JSON.stringify(item)).join(', ')}]`;
    return `[\n${value.map((item) => pad + stringifyJson(item, indent, inlineLists, depth + 1)).join(',\n')}\n${close}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return '{}';
    return `{\n${entries
      .map(([key, item]) => `${pad}${JSON.stringify(key)}: ${stringifyJson(item, indent, inlineLists, depth + 1)}`)
      .join(',\n')}\n${close}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function show(value: unknown): string {
  const text = JSON.stringify(value) ?? 'undefined';
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** Inserta `key` en `node` justo detrás de `afterKey` (o al final si no está). */
function insertKey(node: Record<string, unknown>, key: string, value: unknown, afterKey: string | undefined): void {
  if (afterKey === undefined || !Object.hasOwn(node, afterKey)) {
    node[key] = value;
    return;
  }
  const entries = Object.entries(node);
  for (const [name] of entries) delete node[name];
  for (const [name, item] of entries) {
    node[name] = item;
    if (name === afterKey) node[key] = value;
  }
}

type OpResult = 'applied' | 'done' | { skip: string };

function applyOp(root: Record<string, unknown>, op: JsonOp): OpResult {
  const label = `"${op.path.join('.')}"`;
  if (op.path.length === 0) return { skip: 'una operación no tiene ruta ("path")' };
  const forbidden = op.path.find((key) => FORBIDDEN_KEYS.has(key));
  if (forbidden !== undefined) return { skip: `la ruta no puede contener la clave "${forbidden}"` };

  let node = root;
  for (const [index, key] of op.path.slice(0, -1).entries()) {
    const next = Object.hasOwn(node, key) ? node[key] : undefined;
    if (next === undefined) {
      if (op.op === 'delete' || op.op === 'remove-item') return 'done'; // No hay nada que quitar.
      if (op.op === 'set' && !('was' in op)) {
        const created: Record<string, unknown> = {};
        node[key] = created;
        node = created;
        continue;
      }
      return { skip: `no existe la clave "${op.path.slice(0, index + 1).join('.')}"` };
    }
    if (!isRecord(next)) return { skip: `"${op.path.slice(0, index + 1).join('.')}" no es un objeto` };
    node = next;
  }
  const key = op.path.at(-1) ?? '';
  const exists = Object.hasOwn(node, key);
  const current = exists ? node[key] : undefined;

  switch (op.op) {
    case 'set': {
      if (exists && sameJson(current, op.value)) return 'done';
      if ('was' in op) {
        if (!exists) return { skip: `no existe la clave ${label} (en el ejemplo valía ${show(op.was)})` };
        if (!sameJson(current, op.was)) return { skip: `${label} vale ${show(current)} y en el ejemplo valía ${show(op.was)}` };
      } else if (op.isNew === true && exists) {
        return { skip: `${label} ya existe con otro valor: ${show(current)}` };
      }
      if (exists) node[key] = op.value;
      else insertKey(node, key, op.value, op.afterKey);
      return 'applied';
    }
    case 'delete': {
      if (!exists) return 'done';
      if ('was' in op && !sameJson(current, op.was)) {
        return { skip: `${label} vale ${show(current)} y en el ejemplo valía ${show(op.was)}: no se borra` };
      }
      delete node[key];
      return 'applied';
    }
    case 'add-item': {
      if (!exists) return { skip: `no existe la lista ${label}` };
      if (!Array.isArray(current)) return { skip: `${label} no es una lista` };
      if (current.some((item) => sameJson(item, op.item))) return 'done';
      current.push(op.item);
      return 'applied';
    }
    case 'remove-item': {
      if (!exists) return 'done';
      if (!Array.isArray(current)) return { skip: `${label} no es una lista` };
      const index = current.findIndex((item) => sameJson(item, op.item));
      if (index === -1) return 'done';
      current.splice(index, 1);
      return 'applied';
    }
  }
}

/** Aplica las operaciones al texto de un archivo JSON. Todo o nada. */
export function applyJsonOps(text: string, ops: readonly JsonOp[]): FileOutcome {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: 'skip', reasons: ['el archivo no es JSON válido (¿tiene comentarios o comas finales?)'], notes: [] };
  }
  if (!isRecord(parsed)) return { status: 'skip', reasons: ['el archivo no contiene un objeto JSON'], notes: [] };

  const reasons: string[] = [];
  let applied = 0;
  for (const op of ops) {
    const result = applyOp(parsed, op);
    if (result === 'applied') applied += 1;
    else if (result !== 'done') reasons.push(result.skip);
  }
  if (reasons.length > 0) return { status: 'skip', reasons, notes: [] };
  if (applied === 0) return { status: 'done', reasons: [], notes: [] };
  const next = stringifyJson(parsed, detectIndent(text), usesInlineLists(text)) + (text.endsWith('\n') ? '\n' : '');
  return next === text ? { status: 'done', reasons: [], notes: [] } : { status: 'apply', text: next, reasons: [], notes: [] };
}
