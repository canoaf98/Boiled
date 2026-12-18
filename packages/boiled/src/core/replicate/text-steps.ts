// Pasos de texto anclado de una réplica: insertar, cambiar o borrar un
// bloque de líneas localizándolo por su texto (sin que importen la sangría
// ni los espacios) y por sus líneas vecinas. Ante la duda, no se toca nada.
import {
  type Captures,
  type Compact,
  compactLines,
  compileBlock,
  detectIndentUnit,
  fillWildcards,
  findBlock,
  hasText,
  isBlank,
  leadingSpace,
  type LinePattern,
  matchBlockAt,
  type Occurrence,
  quoteLine,
  reindent,
} from './lines.ts';
import type { DeleteStep, InsertStep, ReplaceStep, TextStep } from './types.ts';

/**
 * Qué pasó con un paso:
 * - `applied`: cambió las líneas (van en `lines`);
 * - `done`: ya estaba aplicado;
 * - `absent`: no hay nada que borrar y no se puede probar que se borrara;
 * - `skip`: no aplica; `reason` dice por qué.
 */
export type StepOutcome =
  | { status: 'applied'; lines: string[]; note?: string }
  | { status: 'done' }
  | { status: 'absent'; what: string }
  | { status: 'skip'; reason: string };

export interface StepContext {
  /** Unidad de sangría del ejemplo (`indent` del script). */
  exampleUnit: string;
}

function lineNumbers(compact: Compact, occurrences: readonly Occurrence[]): string {
  return occurrences.map((occurrence) => String((compact.index[occurrence.pos] ?? 0) + 1)).join(', ');
}

function countBlank(lines: readonly string[], fromEnd: boolean): number {
  let count = 0;
  const ordered = fromEnd ? [...lines].reverse() : lines;
  for (const line of ordered) {
    if (!isBlank(line)) break;
    count += 1;
  }
  return count;
}

function firstTextLine(lines: readonly string[]): string {
  return lines.find((line) => !isBlank(line)) ?? '';
}

function lastTextLine(lines: readonly string[]): string {
  return [...lines].reverse().find((line) => !isBlank(line)) ?? '';
}

interface Anchors {
  before: LinePattern[];
  after: LinePattern[];
  atStart: boolean;
  atEnd: boolean;
}

function anchorsOf(step: TextStep): Anchors {
  return {
    before: compileBlock(step.before),
    after: compileBlock(step.after),
    atStart: step.atStart === true,
    atEnd: step.atEnd === true,
  };
}

/** ¿Están las anclas justo encima de `start` y justo debajo de `end` (posiciones compactas)? */
function anchorsMatch(anchors: Anchors, compact: Compact, start: number, end: number, captures?: Captures): boolean {
  const { before, after } = anchors;
  if (before.length > 0) {
    if (matchBlockAt(before, compact, start - before.length, captures) === undefined) return false;
    if (anchors.atStart && start - before.length !== 0) return false;
  } else if (anchors.atStart && start !== 0) {
    return false;
  }
  if (after.length > 0) {
    if (matchBlockAt(after, compact, end, captures) === undefined) return false;
    if (anchors.atEnd && end + after.length !== compact.text.length) return false;
  } else if (anchors.atEnd && end !== compact.text.length) {
    return false;
  }
  return true;
}

/** Por qué no se encuentra un bloque: la primera línea que falta, o que no van seguidas. */
function missingReason(block: readonly string[], compact: Compact): string {
  for (const line of block) {
    if (isBlank(line)) continue;
    if (findBlock(compileBlock([line]), compact).length === 0) return `ancla no encontrada: no está la línea ${quoteLine(line)}`;
  }
  return `ancla no encontrada: las líneas del bloque ${quoteLine(firstTextLine(block))} existen, pero no seguidas`;
}

/** Sustituye las líneas del destino `[from, to]` (índices compactos, inclusive) por `put`. */
function splice(
  lines: readonly string[],
  compact: Compact,
  from: number,
  to: number,
  find: readonly string[],
  put: readonly string[],
  captures: Captures,
  context: StepContext,
): string[] {
  let first = compact.index[from] ?? 0;
  let last = compact.index[to] ?? first;
  // Las líneas en blanco de los bordes de `find` también forman parte del bloque, si están.
  for (let extra = countBlank(find, false); extra > 0 && first > 0 && isBlank(lines[first - 1] ?? 'x'); extra -= 1) first -= 1;
  for (let extra = countBlank(find, true); extra > 0 && last < lines.length - 1 && isBlank(lines[last + 1] ?? 'x'); extra -= 1) last += 1;

  const placed = reindent(
    put.map((line) => fillWildcards(line, captures)),
    {
      exampleLead: leadingSpace(firstTextLine(find)),
      exampleUnit: context.exampleUnit,
      targetLead: leadingSpace(lines[compact.index[from] ?? 0] ?? ''),
      targetUnit: detectIndentUnit(lines),
    },
  );
  return [...lines.slice(0, first), ...placed, ...lines.slice(last + 1)];
}

function replaceOrDelete(lines: readonly string[], step: ReplaceStep | DeleteStep, context: StepContext): StepOutcome {
  const compact = compactLines(lines);
  const find = compileBlock(step.find);
  if (find.length === 0) return { status: 'skip', reason: 'el paso no tiene líneas que buscar ("find")' };
  const putLines = step.kind === 'replace' ? step.put : [];
  const put = compileBlock(putLines);
  const anchors = anchorsOf(step);

  const anchored = anchors.before.length > 0 || anchors.after.length > 0 || anchors.atStart || anchors.atEnd;
  /** ¿Está `put` en esa posición con las líneas vecinas del ejemplo? */
  const putFits = (done: Occurrence): boolean =>
    anchored && anchorsMatch(anchors, compact, done.pos, done.pos + put.length, done.captures);

  const found = findBlock(find, compact);
  // Un `put` sin texto reconocible ("});") puede estar por todas partes: solo cuenta como hecho junto a sus vecinas.
  const putFound = put.length > 0 ? findBlock(put, compact) : [];
  const already = putLines.some(hasText) ? putFound : putFound.filter(putFits);
  // Un `find` que cae DENTRO de un `put` ya presente está hecho (p. ej. una línea ya envuelta en try/catch).
  const pending = found.filter(
    (candidate) => !already.some((done) => candidate.pos >= done.pos && candidate.pos + find.length <= done.pos + put.length),
  );
  const fits = (candidate: Occurrence): boolean =>
    anchorsMatch(anchors, compact, candidate.pos, candidate.pos + find.length, candidate.captures);
  const exact = pending.filter(fits);

  /** Borrado probado: las vecinas de arriba y de abajo ya están juntas. */
  const deletedHere = (): boolean => {
    const provable =
      anchors.before.length > 0 && anchors.after.length > 0 && [...(step.before ?? []), ...(step.after ?? [])].some(hasText);
    if (!provable) return false;
    for (let gap = 0; gap <= compact.text.length; gap += 1) {
      if (anchorsMatch(anchors, compact, gap, gap)) return true;
    }
    return false;
  };

  // El cambio YA está hecho en su sitio (junto a las vecinas del ejemplo) y ninguna de las
  // apariciones de `find` que quedan tiene esas vecinas: son otros sitios, que el ejemplo
  // nunca tocó. Sin esta comprobación, cada pasada cambiaría una aparición más.
  if (pending.length > 0 && exact.length === 0 && anchored) {
    if (step.kind === 'replace' ? already.some(putFits) : deletedHere()) return { status: 'done' };
  }

  let chosen: Occurrence | undefined;
  if (pending.length === 1) {
    const only = pending[0];
    // Un bloque sin texto reconocible (solo llaves) no basta: además deben coincidir las vecinas.
    if (only !== undefined && !step.find.some(hasText) && !fits(only)) {
      return {
        status: 'skip',
        reason: `ancla no encontrada: el bloque ${quoteLine(firstTextLine(step.find))} solo se reconoce por sus líneas vecinas, y aquí no coinciden`,
      };
    }
    chosen = only;
  } else if (pending.length > 1) {
    if (exact.length !== 1) {
      return {
        status: 'skip',
        reason: `ancla ambigua: el bloque ${quoteLine(firstTextLine(step.find))} aparece ${pending.length} veces (líneas ${lineNumbers(compact, pending)})`,
      };
    }
    chosen = exact[0];
  }

  if (chosen === undefined) {
    if (already.length > 0) return { status: 'done' };
    if (step.kind === 'delete') {
      if (deletedHere()) return { status: 'done' };
      return { status: 'absent', what: quoteLine(firstTextLine(step.find)) };
    }
    return { status: 'skip', reason: missingReason(step.find, compact) };
  }

  const next = splice(lines, compact, chosen.pos, chosen.pos + find.length - 1, step.find, putLines, chosen.captures, context);
  return { status: 'applied', lines: next };
}

function insertAnchored(lines: readonly string[], step: InsertStep, context: StepContext): StepOutcome {
  const compact = compactLines(lines);
  const put = compileBlock(step.put);
  const full = anchorsOf(step);
  if (put.length === 0) return { status: 'skip', reason: 'el paso no tiene líneas que insertar ("put")' };
  if (full.before.length === 0 && full.after.length === 0 && !full.atStart && !full.atEnd) {
    return { status: 'skip', reason: 'el paso de inserción no dice dónde: le faltan "before", "after" o "at"' };
  }
  const total = compact.text.length;

  // ¿Ya está? El bloque aparece seguido y pegado a alguna de sus líneas vecinas.
  const recognizable = step.put.some(hasText);
  for (const occurrence of findBlock(put, compact)) {
    const end = occurrence.pos + put.length;
    const above = full.before.at(-1);
    const below = full.after[0];
    const aboveOk = above === undefined ? full.atStart && occurrence.pos === 0 : matchBlockAt([above], compact, occurrence.pos - 1) !== undefined;
    const belowOk = below === undefined ? full.atEnd && end === total : matchBlockAt([below], compact, end) !== undefined;
    if (recognizable ? aboveOk || belowOk : anchorsMatch(full, compact, occurrence.pos, end)) return { status: 'done' };
  }

  // Huecos donde las anclas están justo encima y justo debajo. Primero con
  // todas las líneas del ancla; si no hay ninguno, con la más cercana de cada lado.
  const near: Anchors = {
    before: full.before.slice(-1),
    after: full.after.slice(0, 1),
    atStart: full.atStart && full.before.length <= 1,
    atEnd: full.atEnd && full.after.length <= 1,
  };
  const nearLines = [lastTextLine(step.before ?? []), firstTextLine(step.after ?? [])];
  const attempts: { anchors: Anchors; texts: readonly string[]; reduced: boolean }[] = [
    { anchors: full, texts: [...(step.before ?? []), ...(step.after ?? [])], reduced: false },
  ];
  if (full.before.length > 1 || full.after.length > 1) attempts.push({ anchors: near, texts: nearLines, reduced: true });

  for (const attempt of attempts) {
    // Un ancla sin texto reconocible ("}" y "});") solo vale fijada al principio o al final del archivo.
    const strong = attempt.texts.some(hasText) || attempt.anchors.atStart || attempt.anchors.atEnd;
    if (!strong) continue;
    const gaps: number[] = [];
    for (let gap = 0; gap <= total; gap += 1) {
      if (anchorsMatch(attempt.anchors, compact, gap, gap)) gaps.push(gap);
    }
    if (gaps.length > 1) {
      const where = gaps.map((gap) => String((compact.index[Math.max(0, gap - 1)] ?? 0) + 1)).join(', ');
      return { status: 'skip', reason: `ancla ambigua: el sitio donde insertar aparece ${gaps.length} veces (líneas ${where})` };
    }
    const gap = gaps[0];
    if (gap === undefined) continue;

    const previous = gap > 0 ? (compact.index[gap - 1] ?? -1) : -1;
    const following = gap < total ? (compact.index[gap] ?? lines.length) : lines.length;
    const blanksHere = following - previous - 1;
    const blanksAbove = countBlank(step.before ?? [], true);
    const blanksBelow = countBlank(step.after ?? [], false);
    let at: number;
    if (previous === -1) at = following - Math.min(blanksBelow, blanksHere);
    else if (blanksAbove === 0) at = previous + 1;
    else if (blanksBelow === 0) at = following;
    else at = previous + 1 + Math.min(blanksAbove, blanksHere);

    const useAbove = previous !== -1 && (step.before ?? []).some((line) => !isBlank(line));
    const placed = reindent(step.put, {
      exampleLead: leadingSpace(useAbove ? lastTextLine(step.before ?? []) : firstTextLine(step.after ?? [])),
      exampleUnit: context.exampleUnit,
      targetLead: leadingSpace(lines[useAbove ? previous : following] ?? ''),
      targetUnit: detectIndentUnit(lines),
    });
    return {
      status: 'applied',
      lines: [...lines.slice(0, at), ...placed, ...lines.slice(at)],
      ...(attempt.reduced ? { note: 'ancla reducida a la línea vecina de cada lado' } : {}),
    };
  }

  const above = lastTextLine(step.before ?? []);
  const below = firstTextLine(step.after ?? []);
  const hasAbove = above !== '' && findBlock(compileBlock([above]), compact).length > 0;
  const hasBelow = below !== '' && findBlock(compileBlock([below]), compact).length > 0;
  if (above !== '' && !hasAbove) return { status: 'skip', reason: `ancla no encontrada: no está la línea de arriba ${quoteLine(above)}` };
  if (below !== '' && !hasBelow) return { status: 'skip', reason: `ancla no encontrada: no está la línea de abajo ${quoteLine(below)}` };
  if (above !== '' && below !== '') {
    return { status: 'skip', reason: `ancla no encontrada: ${quoteLine(above)} y ${quoteLine(below)} existen, pero no están seguidas` };
  }
  return { status: 'skip', reason: 'ancla no encontrada: las líneas vecinas no bastan para saber dónde insertar' };
}

/** Aplica un paso de texto anclado a las líneas de un archivo. */
export function applyTextStep(lines: readonly string[], step: TextStep, context: StepContext): StepOutcome {
  return step.kind === 'insert' ? insertAnchored(lines, step, context) : replaceOrDelete(lines, step, context);
}
