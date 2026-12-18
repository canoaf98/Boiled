import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createTwoFilesPatch, diffArrays } from 'diff';
import { BOM, detectEol, type Eol, hasMixedEol, setEol, toLf } from './eol.ts';
import { UserError } from './errors.ts';
import { dirExists, readTextIfExists } from './fs.ts';
import { paint, plural } from './output.ts';
import { relPosix, resolveInside } from './paths.ts';

/**
 * Qué le pasa a un archivo:
 * - `create`: no existía y se crea.
 * - `modify`: existía y cambia su contenido.
 * - `delete`: existía y se borra.
 * - `conflict`: se quiso crear, pero ya existe con otro contenido (hace falta `--force`).
 * - `skip`: igual que `conflict`, pero quien lo creó pidió saltarlo sin error.
 */
export type ChangeKind = 'create' | 'modify' | 'delete' | 'conflict' | 'skip';

export interface PlannedChange {
  kind: ChangeKind;
  /** Ruta relativa a la raíz del plan, con `/`. */
  path: string;
  /** Contenido actual en disco (`undefined` si no existe). */
  before: string | undefined;
  /** Contenido que quedaría (`undefined` si se borra). */
  after: string | undefined;
}

export type PlanSummary = Record<ChangeKind, number>;

export interface PlanOptions {
  /** Valor de `--force`: `create` sobrescribe los archivos que ya existen. */
  force?: boolean;
}

export interface CreateOptions {
  /**
   * Qué hacer si el archivo ya existe con otro contenido y no hay `--force`:
   * `'error'` (por defecto) lo marca como conflicto; `'skip'` lo salta.
   */
  ifExists?: 'error' | 'skip';
  /** Fin de línea de un archivo nuevo. Por defecto LF. */
  eol?: Eol;
}

export interface RenderOptions {
  /** Colores ANSI en el diff. */
  color?: boolean;
  /** Solo la lista de archivos, sin diffs. */
  summaryOnly?: boolean;
  /** Máximo de diffs que se imprimen; el resto solo se lista. Por defecto 30. */
  maxDiffs?: number;
}

/** Resultado de `toJSON()`: lo que se emite con `--json`. */
export interface PlanJson {
  summary: PlanSummary;
  changes: { kind: ChangeKind; path: string; diff: string }[];
}

interface Entry {
  /** Contenido en disco la primera vez que se tocó el archivo. */
  original: string | undefined;
  /** Contenido pendiente (`undefined` = borrado). */
  current: string | undefined;
}

interface Blocked {
  kind: 'conflict' | 'skip';
  attempted: string;
}

const LABEL: Record<ChangeKind, string> = {
  create: '+ crear    ',
  modify: '~ modificar',
  delete: '- borrar   ',
  conflict: '! conflicto',
  skip: '= omitir   ',
};

const NOTE: Partial<Record<ChangeKind, string>> = {
  conflict: ' (ya existe; usa --force para sobrescribirlo)',
  skip: ' (ya existe; no se toca)',
};

/**
 * Plan de cambios: una lista en memoria de archivos por crear, modificar o
 * borrar. Nada toca el disco hasta llamar a `apply()`.
 *
 * Es el único camino por el que un comando escribe archivos, y garantiza:
 * - dry-run con diff unificado (`render()`),
 * - idempotencia (un cambio que deja el archivo igual no cuenta),
 * - respeto de `--force` al crear,
 * - el fin de línea (LF/CRLF) y el BOM de cada archivo existente (si mezcla
 *   LF y CRLF, cada línea que no cambia conserva el suyo),
 * - que ninguna ruta se sale de la raíz.
 *
 * @example
 * const plan = ctx.plan();
 * plan.create('lambdas/hola/index.ts', 'export const handler = async () => {};\n');
 * plan.update('lambdas/otra/index.ts', (text) => text.replaceAll('foo', 'bar'));
 * return ctx.finish(plan);
 */
export class ChangePlan {
  readonly root: string;
  readonly force: boolean;
  readonly #entries = new Map<string, Entry>();
  readonly #blocked = new Map<string, Blocked>();

  constructor(root: string, options: PlanOptions = {}) {
    this.root = path.resolve(root);
    this.force = options.force ?? false;
  }

  /** Ruta absoluta de un archivo del plan. Lanza si se sale de la raíz. */
  abs(filePath: string): string {
    return resolveInside(this.root, filePath);
  }

  /** Ruta relativa a la raíz, con `/`. Acepta absolutas o relativas. */
  rel(filePath: string): string {
    return relPosix(this.root, this.abs(filePath));
  }

  #entry(relPath: string): Entry {
    let entry = this.#entries.get(relPath);
    if (entry === undefined) {
      const original = readTextIfExists(this.abs(relPath));
      entry = { original, current: original };
      this.#entries.set(relPath, entry);
    }
    return entry;
  }

  /** Ajusta EOL y BOM de `content` a los del archivo que ya existe. */
  #normalize(content: string, reference: string | undefined, fallback: Eol = '\n'): string {
    const eol = reference === undefined ? fallback : detectEol(reference, detectEol(content, fallback));
    const body = content.startsWith(BOM) ? content.slice(1) : content;
    // Archivo con LF y CRLF mezclados: cada línea que no cambia conserva el suyo.
    const text =
      reference !== undefined && hasMixedEol(reference) ? keepLineEndings(reference.replace(BOM, ''), body, eol) : setEol(body, eol);
    const keepBom = reference === undefined ? content.startsWith(BOM) : reference.startsWith(BOM);
    return keepBom ? BOM + text : text;
  }

  /** ¿Existirá el archivo teniendo en cuenta los cambios pendientes? */
  exists(filePath: string): boolean {
    return this.read(filePath) !== undefined;
  }

  /**
   * Contenido del archivo teniendo en cuenta los cambios pendientes.
   * `undefined` si no existe (o si está pendiente de borrarse).
   * Lee siempre por aquí y no con `fs`: así varios pasos se encadenan bien.
   */
  read(filePath: string): string | undefined {
    const relPath = this.rel(filePath);
    const entry = this.#entries.get(relPath);
    return entry === undefined ? readTextIfExists(this.abs(relPath)) : entry.current;
  }

  /**
   * Crea un archivo nuevo (scaffolding). Si ya existe:
   * - con el mismo contenido: no pasa nada (idempotente);
   * - con otro contenido y `--force`: se sobrescribe;
   * - con otro contenido sin `--force`: conflicto (o `skip` si se pidió).
   *
   * Devuelve qué ocurrió; `'unchanged'` significa que ya estaba igual.
   */
  create(filePath: string, content: string, options: CreateOptions = {}): ChangeKind | 'unchanged' {
    const relPath = this.rel(filePath);
    if (dirExists(this.abs(relPath))) {
      throw new UserError(`No se puede crear el archivo "${relPath}": ya existe un directorio con ese nombre.`);
    }
    const entry = this.#entry(relPath);
    const next = this.#normalize(content, entry.current, options.eol);

    if (entry.current === undefined) {
      entry.current = next;
      this.#blocked.delete(relPath);
      return entry.original === next ? 'unchanged' : entry.original === undefined ? 'create' : 'modify';
    }
    if (entry.current === next) return 'unchanged';
    if (this.force) {
      entry.current = next;
      this.#blocked.delete(relPath);
      return entry.original === undefined ? 'create' : 'modify';
    }
    const kind = options.ifExists === 'skip' ? 'skip' : 'conflict';
    this.#blocked.set(relPath, { kind, attempted: next });
    return kind;
  }

  /**
   * Cambia el contenido de un archivo que ya existe. Conserva su fin de
   * línea. Devuelve `false` si el contenido queda igual (no hay cambio).
   */
  modify(filePath: string, content: string): boolean {
    const relPath = this.rel(filePath);
    const entry = this.#entry(relPath);
    if (entry.current === undefined) {
      throw new UserError(`No se puede modificar "${relPath}": el archivo no existe.`);
    }
    const next = this.#normalize(content, entry.current);
    if (next === entry.current) return false;
    entry.current = next;
    return true;
  }

  /**
   * Lee un archivo, le aplica `transform` y guarda el resultado.
   * Es el atajo habitual de un codemod de texto. Devuelve `false` si no cambia.
   */
  update(filePath: string, transform: (text: string) => string): boolean {
    const current = this.read(filePath);
    if (current === undefined) {
      throw new UserError(`No se puede modificar "${this.rel(filePath)}": el archivo no existe.`);
    }
    return this.modify(filePath, transform(current));
  }

  /**
   * Crea el archivo o lo modifica si ya existe, sin conflictos ni `--force`.
   * Para archivos que el comando "posee" (un índice generado, por ejemplo).
   */
  upsert(filePath: string, content: string, options: Pick<CreateOptions, 'eol'> = {}): boolean {
    const relPath = this.rel(filePath);
    const entry = this.#entry(relPath);
    const next = this.#normalize(content, entry.current, options.eol);
    if (next === entry.current) return false;
    entry.current = next;
    this.#blocked.delete(relPath);
    return true;
  }

  /** Marca un archivo para borrarlo. Devuelve `false` si no existía. */
  delete(filePath: string): boolean {
    const relPath = this.rel(filePath);
    const entry = this.#entry(relPath);
    this.#blocked.delete(relPath);
    if (entry.current === undefined) return false;
    entry.current = undefined;
    return true;
  }

  /** Los cambios reales, en el orden en que se registraron. */
  changes(): PlannedChange[] {
    const changes: PlannedChange[] = [];
    for (const [relPath, entry] of this.#entries) {
      const blocked = this.#blocked.get(relPath);
      if (blocked !== undefined) {
        changes.push({ kind: blocked.kind, path: relPath, before: entry.original, after: blocked.attempted });
        continue;
      }
      if (entry.original === entry.current) continue;
      const kind: ChangeKind =
        entry.original === undefined ? 'create' : entry.current === undefined ? 'delete' : 'modify';
      changes.push({ kind, path: relPath, before: entry.original, after: entry.current });
    }
    return changes;
  }

  /** `true` si no hay nada que escribir ni que avisar. */
  isEmpty(): boolean {
    return this.changes().length === 0;
  }

  /** Los archivos que no se pueden crear porque ya existen (sin `--force`). */
  conflicts(): PlannedChange[] {
    return this.changes().filter((change) => change.kind === 'conflict');
  }

  summary(): PlanSummary {
    const summary: PlanSummary = { create: 0, modify: 0, delete: 0, conflict: 0, skip: 0 };
    for (const change of this.changes()) summary[change.kind] += 1;
    return summary;
  }

  /** Diff unificado de un cambio. Siempre con LF para que se lea igual en cualquier sistema. */
  diff(change: PlannedChange): string {
    const before = toLf(change.before ?? '').replace(BOM, '');
    const after = toLf(change.after ?? '').replace(BOM, '');
    const oldName = change.before === undefined ? '/dev/null' : `a/${change.path}`;
    const newName = change.after === undefined ? '/dev/null' : `b/${change.path}`;
    const patch = createTwoFilesPatch(oldName, newName, before, after, undefined, undefined, { context: 3 });
    // Se quita la línea separadora "====" que añade la librería.
    return patch.slice(patch.indexOf('--- ')).trimEnd();
  }

  /**
   * Texto del dry-run: una línea por archivo y, debajo, su diff unificado.
   */
  render(options: RenderOptions = {}): string {
    const color = options.color ?? false;
    const maxDiffs = options.maxDiffs ?? 30;
    const changes = this.changes();
    const lines: string[] = [];
    let diffs = 0;
    let omitted = 0;

    for (const change of changes) {
      lines.push(paint(`${LABEL[change.kind]} ${change.path}${NOTE[change.kind] ?? ''}`, 'bold', color));
      if (options.summaryOnly === true || change.kind === 'skip') continue;
      if (diffs >= maxDiffs) {
        omitted += 1;
        continue;
      }
      diffs += 1;
      for (const line of this.diff(change).split('\n')) {
        const style = line.startsWith('@@')
          ? 'cyan'
          : line.startsWith('+')
            ? 'green'
            : line.startsWith('-')
              ? 'red'
              : undefined;
        lines.push(style === undefined ? line : paint(line, style, color));
      }
      lines.push('');
    }
    if (omitted > 0) {
      lines.push(`(${plural(omitted, 'diff')} sin mostrar: acota con --filter para verlos)`);
    }
    return lines.join('\n').trimEnd();
  }

  /** Forma del plan para `--json`. */
  toJSON(): PlanJson {
    return {
      summary: this.summary(),
      changes: this.changes().map((change) => ({
        kind: change.kind,
        path: change.path,
        diff: change.kind === 'skip' ? '' : this.diff(change),
      })),
    };
  }

  /**
   * Escribe los cambios en disco. Si hay conflictos no escribe NADA y lanza
   * `UserError`. Devuelve el resumen de lo aplicado.
   */
  apply(): PlanSummary {
    const changes = this.changes();
    const conflicts = changes.filter((change) => change.kind === 'conflict');
    if (conflicts.length > 0) throw conflictError(conflicts);

    for (const change of changes) {
      if (change.kind === 'skip') continue;
      const absolute = this.abs(change.path);
      if (change.after === undefined) {
        rmSync(absolute, { force: true });
      } else {
        mkdirSync(path.dirname(absolute), { recursive: true });
        writeFileSync(absolute, change.after, 'utf8');
      }
    }
    const summary = this.summary();
    // Tras aplicar, el disco ya es la nueva referencia: el plan queda vacío.
    this.#entries.clear();
    this.#blocked.clear();
    return summary;
  }
}

/**
 * Para archivos con fines de línea mezclados: devuelve `content` dejando en
 * cada línea que ya estaba en `reference` su terminador original (LF o CRLF).
 * Las líneas nuevas usan `eol`, el dominante del archivo. Así `--write` solo
 * toca las líneas que enseña el diff del dry-run.
 */
function keepLineEndings(reference: string, content: string, eol: Eol): string {
  const oldLines = reference.split('\n');
  // Terminador de cada línea antigua; la última no tiene (lo que hay tras el último salto).
  const oldEols = oldLines.map((line, index): Eol | undefined =>
    index === oldLines.length - 1 ? undefined : line.endsWith('\r') ? '\r\n' : '\n',
  );
  const oldTexts = oldLines.map((line) => line.replace(/\r$/, ''));
  const newTexts = toLf(content).split('\n');

  const newEols: (Eol | undefined)[] = [];
  let oldIndex = 0;
  for (const part of diffArrays(oldTexts, newTexts)) {
    if (part.removed === true) {
      oldIndex += part.value.length;
    } else if (part.added === true) {
      for (let count = 0; count < part.value.length; count += 1) newEols.push(undefined);
    } else {
      for (let count = 0; count < part.value.length; count += 1) newEols.push(oldEols[oldIndex + count]);
      oldIndex += part.value.length;
    }
  }
  return newTexts
    .map((line, index) => (index === newTexts.length - 1 ? line : line + (newEols[index] ?? eol)))
    .join('');
}

/** Error estándar cuando el scaffolding choca con archivos existentes. */
export function conflictError(conflicts: readonly PlannedChange[]): UserError {
  const list = conflicts.map((change) => `  - ${change.path}`).join('\n');
  return new UserError(
    `${plural(conflicts.length, 'archivo ya existe', 'archivos ya existen')} con otro contenido y no se sobrescribe sin permiso:\n${list}`,
    { hint: 'Usa --force para sobrescribir, o elige otro nombre.' },
  );
}

/** Frase corta con el resumen: "2 creados, 1 modificado". */
export function describeSummary(summary: PlanSummary): string {
  const parts: string[] = [];
  if (summary.create > 0) parts.push(plural(summary.create, 'creado'));
  if (summary.modify > 0) parts.push(plural(summary.modify, 'modificado'));
  if (summary.delete > 0) parts.push(plural(summary.delete, 'borrado'));
  if (summary.skip > 0) parts.push(plural(summary.skip, 'omitido'));
  if (summary.conflict > 0) parts.push(plural(summary.conflict, 'conflicto'));
  return parts.length === 0 ? 'sin cambios' : parts.join(', ');
}
