// Aprende el cambio de UN archivo de ejemplo: compara su versión base con la
// editada a mano y lo convierte en pasos declarativos (los datos del script).
import { diffArrays } from 'diff';
import { stripBom, toLf } from '../eol.ts';
import { UserError } from '../errors.ts';
import { isRecord } from '../fs.ts';
import { applyReplicaFile } from './apply.ts';
import { learnJson, sameJson } from './json.ts';
import { detectIndentUnit, isBlank, normalizeLine, splitLines } from './lines.ts';
import { createGeneralizer, hasReservedMarker, mapReplicaFile, nameVariants } from './names.ts';
import { diffImports, isCodeFile, learnScopedInsert, parseSource, summarizeImports } from './structure.ts';
import type { DeleteStep, ImportStep, InsertStep, ReplaceStep, ReplicaFile, ReplicaStep, TextStep } from './types.ts';

export interface LearnOptions {
  /** Ruta del ejemplo, relativa a la raíz. */
  example: string;
  /** Versión base (la de git). `undefined` = el archivo es nuevo. */
  before: string | undefined;
  /** Versión editada a mano. */
  after: string;
  /** Patrón de destinos (ya deducido o dado con `--to`). */
  targets: string;
  /** Nombre propio del ejemplo (valor de `{name}`); `undefined` = no se generalizan nombres. */
  name?: string | undefined;
  /** Solo texto anclado: sin pasos `import` ni posiciones por estructura. */
  textOnly?: boolean | undefined;
}

export interface Learned {
  file: ReplicaFile;
  /** Cuántas apariciones del nombre se cambiaron por marcadores. */
  generalized: number;
  /** Avisos para quien ejecuta el comando. */
  warnings: string[];
}

/** Un bloque del diff: líneas `[bStart, bEnd)` de la base cambiadas por `[eStart, eEnd)` del editado. */
interface Hunk {
  bStart: number;
  bEnd: number;
  eStart: number;
  eEnd: number;
}

function diffHunks(base: readonly string[], edited: readonly string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | undefined;
  let b = 0;
  let e = 0;
  for (const part of diffArrays([...base], [...edited])) {
    const size = part.value.length;
    if (part.added !== true && part.removed !== true) {
      current = undefined;
      b += size;
      e += size;
      continue;
    }
    if (current === undefined) {
      current = { bStart: b, bEnd: b, eStart: e, eEnd: e };
      hunks.push(current);
    }
    if (part.removed === true) {
      b += size;
      current.bEnd = b;
    } else {
      e += size;
      current.eEnd = e;
    }
  }
  return hunks;
}

const compactOf = (lines: readonly string[]): string[] => lines.filter((line) => !isBlank(line)).map(normalizeLine);

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

/**
 * Una inserción entre líneas repetidas se puede "cortar" por varios sitios
 * (añadir un `it(...)` al final de un `describe` puede salir como "});" +
 * prueba, o como prueba + "});"). Se elige el corte que deja sentencias
 * enteras: que no empiece por un cierre y, si puede, que empiece en blanco.
 */
function slideInsert(hunk: Hunk, edited: readonly string[], low: number, high: number): Hunk {
  const size = hunk.eEnd - hunk.eStart;
  const score = (start: number): number => {
    const block = edited.slice(start, start + size);
    const firstText = block.find((line) => !isBlank(line)) ?? '';
    return (
      (/^[}\])]/.test(firstText.trim()) ? 0 : 4) + (isBlank(block[0] ?? '') ? 2 : 0) + (isBlank(block.at(-1) ?? '') ? 0 : 1)
    );
  };
  let best = hunk.eStart;
  let bestScore = score(best);
  // Hacia arriba: la línea de encima es igual que la última del bloque.
  for (let start = hunk.eStart; start - 1 >= low && edited[start - 1] === edited[start - 1 + size]; start -= 1) {
    if (score(start - 1) > bestScore) {
      best = start - 1;
      bestScore = score(best);
    }
  }
  // Hacia abajo: la línea de debajo es igual que la primera del bloque.
  for (let start = hunk.eStart; start + size < high && edited[start] === edited[start + size]; start += 1) {
    if (score(start + 1) > bestScore) {
      best = start + 1;
      bestScore = score(best);
    }
  }
  const shift = best - hunk.eStart;
  return { bStart: hunk.bStart + shift, bEnd: hunk.bEnd + shift, eStart: best, eEnd: best + size };
}

/** Líneas vecinas que sirven de ancla: hasta 2 con texto por lado, sin salir de `[low, high)`. */
function contextOf(
  base: readonly string[],
  hunk: Hunk,
  low: number,
  high: number,
): Pick<TextStep, 'before' | 'after' | 'atStart' | 'atEnd'> {
  const WANTED = 2;
  let from = hunk.bStart;
  let seen = 0;
  for (let line = hunk.bStart - 1; line >= low && seen < WANTED; line -= 1) {
    if (!isBlank(base[line] ?? '')) {
      seen += 1;
      from = line;
    }
  }
  let to = hunk.bEnd;
  seen = 0;
  for (let line = hunk.bEnd; line < high && seen < WANTED; line += 1) {
    if (!isBlank(base[line] ?? '')) {
      seen += 1;
      to = line + 1;
    }
  }
  const before = base.slice(from, hunk.bStart);
  const after = base.slice(hunk.bEnd, to);
  const context: Pick<TextStep, 'before' | 'after' | 'atStart' | 'atEnd'> = {};
  if (before.length > 0) context.before = before;
  if (after.length > 0) context.after = after;
  // ¿Llega el ancla al borde del archivo? Entonces queda fijada a él.
  if (low === 0 && base.slice(0, from).every(isBlank)) context.atStart = true;
  if (high === base.length && base.slice(to).every(isBlank)) context.atEnd = true;
  return context;
}

interface StepsResult {
  steps: ReplicaStep[];
  /** Bloques que solo cambian espacios o líneas en blanco. */
  spacingOnly: number;
}

function learnSteps(example: string, baseText: string, editedText: string, structural: boolean): StepsResult {
  const base = splitLines(baseText).lines;
  const edited = splitLines(editedText).lines;
  const original = diffHunks(base, edited);
  let hunks = original.map((hunk) => ({ ...hunk }));

  // 1. Imports por estructura: se sacan del diff las líneas que son imports.
  let importAdds: ImportStep[] = [];
  let importRemoves: ImportStep[] = [];
  if (structural) {
    const baseImports = summarizeImports(parseSource(baseText, example, 'base'));
    const editedImports = summarizeImports(parseSource(editedText, example, 'edited'));
    const diff = diffImports(baseImports, editedImports);
    if (diff !== undefined && diff.add.length + diff.remove.length > 0) {
      const inRanges = (ranges: readonly [number, number][], line: number): boolean =>
        ranges.some(([from, to]) => line >= from && line <= to);
      const stripped = hunks.map((hunk) => {
        const next = { ...hunk };
        while (next.bStart < next.bEnd && inRanges(baseImports.ranges, next.bStart)) next.bStart += 1;
        while (next.bEnd > next.bStart && inRanges(baseImports.ranges, next.bEnd - 1)) next.bEnd -= 1;
        while (next.eStart < next.eEnd && inRanges(editedImports.ranges, next.eStart)) next.eStart += 1;
        while (next.eEnd > next.eStart && inRanges(editedImports.ranges, next.eEnd - 1)) next.eEnd -= 1;
        return next;
      });
      const leftover = stripped.some((hunk) => {
        for (let line = hunk.bStart; line < hunk.bEnd; line += 1) if (inRanges(baseImports.ranges, line)) return true;
        for (let line = hunk.eStart; line < hunk.eEnd; line += 1) if (inRanges(editedImports.ranges, line)) return true;
        return false;
      });
      // Si un bloque mezcla imports con otra cosa por en medio, todo va como texto.
      if (!leftover) {
        hunks = stripped;
        importAdds = diff.add;
        importRemoves = diff.remove;
      }
    }
  }

  // 2. Cada bloque restante es un paso.
  const steps: ReplicaStep[] = [];
  let spacingOnly = 0;
  const editedFile = structural ? parseSource(editedText, example, 'edited') : undefined;
  hunks.forEach((raw, index) => {
    const removed = base.slice(raw.bStart, raw.bEnd);
    const added = edited.slice(raw.eStart, raw.eEnd);
    if (removed.length === 0 && added.length === 0) return; // Era solo de imports.
    if (sameLines(compactOf(removed), compactOf(added))) {
      // Con imports por estructura, un bloque vacío tras quitar los imports no es un aviso.
      if (compactOf(removed).length > 0 || importAdds.length + importRemoves.length === 0) spacingOnly += 1;
      return;
    }
    // Límites: las anclas no cruzan otros bloques cambiados (ni puntos de inserción).
    const previous = original[index - 1];
    const following = original[index + 1];
    const low = previous === undefined ? 0 : previous.bEnd;
    const high = following === undefined ? base.length : following.bStart;

    if (removed.length === 0) {
      const lowE = previous === undefined ? 0 : previous.eEnd;
      const highE = following === undefined ? edited.length : following.eStart;
      const hunk = slideInsert(raw, edited, lowE, highE);
      const scoped =
        editedFile === undefined ? undefined : learnScopedInsert(editedFile, edited, hunk.eStart, hunk.eEnd);
      if (scoped !== undefined) {
        steps.push(scoped);
        return;
      }
      const context = contextOf(base, hunk, low, high);
      const step: InsertStep = { kind: 'insert', ...pickBefore(context), put: edited.slice(hunk.eStart, hunk.eEnd) };
      steps.push(orderStep(step, context));
      return;
    }
    const context = contextOf(base, raw, low, high);
    if (added.length === 0) {
      const step: DeleteStep = { kind: 'delete', ...pickBefore(context), find: removed };
      steps.push(orderStep(step, context));
    } else {
      const step: ReplaceStep = { kind: 'replace', ...pickBefore(context), find: removed, put: added };
      steps.push(orderStep(step, context));
    }
  });

  // Los imports nuevos van primero (lo que se inserta puede usarlos); las bajas, al final.
  return { steps: [...importAdds, ...steps, ...importRemoves], spacingOnly };
}

/** Solo `before`, para que quede delante de `find`/`put` al escribir el script. */
function pickBefore(context: Pick<TextStep, 'before'>): Pick<TextStep, 'before'> {
  return context.before === undefined ? {} : { before: context.before };
}

/** Añade el resto del ancla (`after`, `atStart`, `atEnd`) detrás de `find`/`put`. */
function orderStep<T extends TextStep>(step: T, context: Pick<TextStep, 'after' | 'atStart' | 'atEnd'>): T {
  if (context.after !== undefined) step.after = context.after;
  if (context.atStart === true) step.atStart = true;
  if (context.atEnd === true) step.atEnd = true;
  return step;
}

function isStructural(step: ReplicaStep): boolean {
  return step.kind === 'import' || (step.kind === 'insert' && step.at !== undefined);
}

/** Líneas con contenido que no son de imports: lo que debe coincidir aunque los imports cambien de sitio. */
function bodyLines(text: string, relPath: string, skipImports: boolean): string[] {
  const lines = splitLines(text).lines;
  const ranges = skipImports ? summarizeImports(parseSource(text, relPath, 'check')).ranges : [];
  return lines
    .filter((line, index) => !isBlank(line) && !ranges.some(([from, to]) => index >= from && index <= to))
    .map((line) => line.trimEnd());
}

/** ¿Reproduce `result` la edición hecha a mano? Las líneas en blanco no cuentan. */
function reproduces(file: ReplicaFile, result: string, expected: string): boolean {
  if (result === expected) return true;
  if (file.create !== undefined) return false;
  if (file.json !== undefined) {
    try {
      return sameJson(JSON.parse(result), JSON.parse(expected));
    } catch {
      return false;
    }
  }
  const structural = (file.steps ?? []).some(isStructural);
  if (!sameLines(bodyLines(result, file.example, structural), bodyLines(expected, file.example, structural))) return false;
  if (!structural) return true;
  const a = summarizeImports(parseSource(result, file.example, 'check')).entries;
  const b = summarizeImports(parseSource(expected, file.example, 'check')).entries;
  return a.size === b.size && [...a].every((entry) => b.has(entry));
}

/**
 * Autocomprobación: los pasos, aplicados a la base del ejemplo, deben dar el
 * ejemplo editado; y aplicados al ejemplo ya editado, "ya aplicado".
 */
function selfCheck(file: ReplicaFile, before: string | undefined, after: string, name: string | undefined): string | undefined {
  const options = { relPath: file.example, name };
  const first = applyReplicaFile(file, before, options);
  if (first.status !== 'apply' || first.text === undefined) {
    return `sobre la versión base el cambio sale como "${first.status}"${first.reasons.length > 0 ? `: ${first.reasons.join('; ')}` : ''}`;
  }
  if (!reproduces(file, first.text, after)) return 'aplicado a la versión base no reproduce tu edición';
  const second = applyReplicaFile(file, after, options);
  if (second.status !== 'done') return 'aplicado a tu archivo ya editado no se reconoce como "ya aplicado"';
  return undefined;
}

/** Aprende el cambio de un archivo de ejemplo y lo devuelve listo para el script. */
export function learnFile(options: LearnOptions): Learned {
  const { example, targets } = options;
  const after = toLf(stripBom(options.after));
  const before = options.before === undefined ? undefined : toLf(stripBom(options.before));
  const warnings: string[] = [];

  if (after.includes('\u0000')) throw new UserError(`"${example}" no parece un archivo de texto: no se puede replicar.`);
  if (before === after) {
    throw new UserError(`"${example}" no tiene cambios que replicar: está igual que en la versión base.`, {
      hint: 'Edita el archivo a mano (sin hacer commit) y repite, o señala el commit que lo cambió con --commit <sha>.',
    });
  }
  if (hasReservedMarker(after) || (before !== undefined && hasReservedMarker(before))) {
    throw new UserError(
      `"${example}" contiene un texto reservado de las réplicas ({{name-kebab}}, {{1}}…): no se puede aprender de él.`,
    );
  }

  const variants = options.name === undefined ? undefined : nameVariants(options.name);
  const generalize = variants === undefined ? undefined : createGeneralizer(variants);
  const finish = (raw: ReplicaFile): ReplicaFile => (generalize === undefined ? raw : mapReplicaFile(raw, generalize));

  const build = (structural: boolean): { file: ReplicaFile; spacingOnly: number } => {
    if (before === undefined) return { file: { example, targets, create: after.split('\n') }, spacingOnly: 0 };
    if (example.endsWith('.json')) {
      try {
        const a: unknown = JSON.parse(before);
        const b: unknown = JSON.parse(after);
        if (isRecord(a) && isRecord(b)) return { file: { example, targets, json: learnJson(a, b) }, spacingOnly: 0 };
      } catch {
        // JSON con comentarios o roto: se trata como texto.
      }
    }
    const { steps, spacingOnly } = learnSteps(example, before, after, structural);
    return { file: { example, targets, indent: detectIndentUnit(splitLines(after).lines), steps }, spacingOnly };
  };

  const attempts = options.textOnly !== true && isCodeFile(example) ? [true, false] : [false];
  let failure = '';
  for (const structural of attempts) {
    const count = generalize?.count() ?? 0;
    const { file: raw, spacingOnly } = build(structural);
    const size = (raw.steps ?? raw.json ?? raw.create ?? []).length;
    if (size === 0) {
      throw new UserError(
        spacingOnly > 0
          ? `"${example}" solo cambia espacios o líneas en blanco: eso no se puede replicar (los destinos se comparan sin mirar la sangría).`
          : `"${example}" no tiene cambios que replicar.`,
      );
    }
    const file = finish(raw);
    const problem = selfCheck(file, before, after, options.name);
    if (problem === undefined) {
      if (spacingOnly > 0) {
        warnings.push(
          `${example}: ${spacingOnly === 1 ? 'un bloque solo cambia' : `${spacingOnly} bloques solo cambian`} espacios o líneas en blanco; no se replica.`,
        );
      }
      return { file, generalized: (generalize?.count() ?? 0) - count, warnings };
    }
    failure = problem;
  }
  throw new UserError(`No se pudo aprender de forma fiable el cambio de "${example}": ${failure}.`, {
    hint: 'Prueba con un cambio más pequeño (un bloque cada vez) o escribe un codemod con: yarn boiled new codemod <nombre>',
  });
}
