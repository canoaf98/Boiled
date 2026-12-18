// Utilidades de líneas para el motor de réplicas: comparar sin que importen
// la sangría ni los espacios, comodines {{1}} y recolocar la sangría.

/** Una línea sin sangría y con los espacios seguidos reducidos a uno. */
export function normalizeLine(line: string): string {
  return line.trim().replace(/\s+/g, ' ');
}

export function isBlank(line: string): boolean {
  return line.trim() === '';
}

/** ¿Tiene la línea algo reconocible (letras o números)? `});` y `}` no lo tienen. */
export function hasText(line: string): boolean {
  return /[\p{L}\p{N}]/u.test(line);
}

/** Texto en líneas. El salto final no cuenta como línea: se recuerda aparte. */
export interface TextLines {
  lines: string[];
  finalNewline: boolean;
}

export function splitLines(text: string): TextLines {
  if (text === '') return { lines: [], finalNewline: false };
  const finalNewline = text.endsWith('\n');
  const lines = (finalNewline ? text.slice(0, -1) : text).split('\n');
  return { lines, finalNewline };
}

export function joinLines(lines: readonly string[], finalNewline: boolean): string {
  return lines.join('\n') + (finalNewline && lines.length > 0 ? '\n' : '');
}

/** Las líneas NO vacías de un archivo, normalizadas, con su posición original. */
export interface Compact {
  /** Línea normalizada. */
  text: string[];
  /** Línea original sin sangría (para capturar comodines sin perder espacios). */
  raw: string[];
  /** Índice de la línea en el archivo. */
  index: number[];
}

export function compactLines(lines: readonly string[]): Compact {
  const compact: Compact = { text: [], raw: [], index: [] };
  lines.forEach((line, index) => {
    if (isBlank(line)) return;
    compact.text.push(normalizeLine(line));
    compact.raw.push(line.trim());
    compact.index.push(index);
  });
  return compact;
}

/** Comodín de un paso: `{{1}}`, `{{2}}`… ("aquí puede ir cualquier cosa"). */
const WILDCARD = /\{\{(\d+)\}\}/g;

export function hasWildcard(line: string): boolean {
  return /\{\{\d+\}\}/.test(line);
}

/** Una línea de `find`, `before` o `after` lista para comparar. */
export interface LinePattern {
  /** Línea normalizada (sin comodines se compara tal cual). */
  literal: string;
  /** Con comodines: expresión que casa la línea original sin sangría. */
  regex?: RegExp;
  /** Número de comodín de cada grupo de `regex`, en orden. */
  ids?: string[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function compileLine(line: string): LinePattern {
  const literal = normalizeLine(line);
  if (!hasWildcard(literal)) return { literal };
  const ids: string[] = [];
  let source = '';
  let last = 0;
  for (const match of literal.matchAll(WILDCARD)) {
    source += escapeRegExp(literal.slice(last, match.index)).replaceAll(' ', '\\s+');
    const id = match[1] ?? '';
    const seen = ids.indexOf(id);
    if (seen === -1) {
      ids.push(id);
      source += '(.+?)';
    } else {
      source += `\\${seen + 1}`;
    }
    last = match.index + match[0].length;
  }
  source += escapeRegExp(literal.slice(last)).replaceAll(' ', '\\s+');
  return { literal, regex: new RegExp(`^${source}$`, 'u'), ids };
}

/** Las líneas no vacías de un bloque, compiladas. */
export function compileBlock(lines: readonly string[] | undefined): LinePattern[] {
  return (lines ?? []).filter((line) => !isBlank(line)).map(compileLine);
}

export type Captures = Map<string, string>;

/**
 * ¿Casa el bloque en la posición `pos` de las líneas compactas? Devuelve lo
 * que capturó cada comodín (coherente entre líneas), o `undefined` si no casa.
 */
export function matchBlockAt(
  block: readonly LinePattern[],
  compact: Compact,
  pos: number,
  captures: Captures = new Map(),
): Captures | undefined {
  if (pos < 0 || pos + block.length > compact.text.length) return undefined;
  const result: Captures = new Map(captures);
  for (const [offset, pattern] of block.entries()) {
    if (pattern.regex === undefined) {
      if (compact.text[pos + offset] !== pattern.literal) return undefined;
      continue;
    }
    const match = pattern.regex.exec(compact.raw[pos + offset] ?? '');
    if (match === null) return undefined;
    for (const [group, id] of (pattern.ids ?? []).entries()) {
      const value = match[group + 1] ?? '';
      const known = result.get(id);
      if (known !== undefined && known !== value) return undefined;
      result.set(id, value);
    }
  }
  return result;
}

export interface Occurrence {
  pos: number;
  captures: Captures;
}

/** Todas las posiciones (en líneas compactas) donde aparece el bloque. */
export function findBlock(block: readonly LinePattern[], compact: Compact): Occurrence[] {
  if (block.length === 0) return [];
  const found: Occurrence[] = [];
  for (let pos = 0; pos + block.length <= compact.text.length; pos += 1) {
    const captures = matchBlockAt(block, compact, pos);
    if (captures !== undefined) found.push({ pos, captures });
  }
  return found;
}

/** Sustituye en una línea de `put` cada comodín por lo que capturó. */
export function fillWildcards(line: string, captures: Captures): string {
  return line.replace(WILDCARD, (whole, id: string) => captures.get(id) ?? whole);
}

/** Sangría (espacios y tabuladores iniciales) de una línea. */
export function leadingSpace(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? '';
}

/**
 * Unidad de sangría de un archivo: un tabulador, o el menor número de
 * espacios (2 o más) con el que empieza alguna línea. Por defecto, 2 espacios.
 */
export function detectIndentUnit(lines: readonly string[]): string {
  let smallest = 0;
  for (const line of lines) {
    if (isBlank(line)) continue;
    const lead = leadingSpace(line);
    if (lead.startsWith('\t')) return '\t';
    // Las líneas " * …" de un comentario de bloque llevan un espacio de más: no cuentan.
    if (lead.length < 2 || line.trimStart().startsWith('*')) continue;
    if (smallest === 0 || lead.length < smallest) smallest = lead.length;
  }
  return ' '.repeat(smallest === 0 ? 2 : Math.min(smallest, 8));
}

/** Niveles de sangría de un prefijo: tabuladores + espacios / unidad. */
export function indentLevel(lead: string, unit: string): number {
  const tabs = lead.split('\t').length - 1;
  const spaces = lead.length - tabs;
  const width = unit === '\t' ? 4 : unit.length;
  return tabs + spaces / width;
}

function makeIndent(level: number, unit: string): string {
  const safe = Math.max(0, level);
  const whole = Math.floor(safe + 1e-9);
  const width = unit === '\t' ? 4 : unit.length;
  return unit.repeat(whole) + ' '.repeat(Math.round((safe - whole) * width));
}

export interface IndentContext {
  /** Sangría de la línea de referencia en el ejemplo. */
  exampleLead: string;
  /** Unidad de sangría del ejemplo. */
  exampleUnit: string;
  /** Sangría de la línea homóloga en el destino. */
  targetLead: string;
  /** Unidad de sangría del destino. */
  targetUnit: string;
}

/**
 * Recoloca las líneas nuevas: conserva su nivel RELATIVO a la línea de
 * referencia del ejemplo y lo aplica sobre la sangría de la línea homóloga
 * del destino, con la unidad del destino (2 espacios, 4 o tabulador).
 */
export function reindent(lines: readonly string[], context: IndentContext): string[] {
  const base = indentLevel(context.exampleLead, context.exampleUnit);
  const targetBase = indentLevel(context.targetLead, context.targetUnit);
  const sameUnit = context.exampleUnit === context.targetUnit;
  return lines.map((line) => {
    if (isBlank(line)) return '';
    const lead = leadingSpace(line);
    const body = line.slice(lead.length);
    if (sameUnit && lead.startsWith(context.exampleLead)) {
      // Caso habitual: misma unidad. Se cambia solo el prefijo común.
      return context.targetLead + lead.slice(context.exampleLead.length) + body;
    }
    const relative = indentLevel(lead, context.exampleUnit) - base;
    if (relative >= 0) return context.targetLead + makeIndent(relative, context.targetUnit) + body;
    return makeIndent(targetBase + relative, context.targetUnit) + body;
  });
}

/** Quita la sangría común de un bloque (las líneas vacías no cuentan). */
export function dedent(lines: readonly string[]): string[] {
  let common: string | undefined;
  for (const line of lines) {
    if (isBlank(line)) continue;
    const lead = leadingSpace(line);
    if (common === undefined) {
      common = lead;
      continue;
    }
    let size = 0;
    while (size < common.length && size < lead.length && common[size] === lead[size]) size += 1;
    common = common.slice(0, size);
  }
  const cut = common?.length ?? 0;
  return lines.map((line) => (isBlank(line) ? '' : line.slice(cut)));
}

/** Recorta un texto largo para citarlo en un mensaje. */
export function quoteLine(line: string, max = 400): string {
  const text = normalizeLine(line);
  return `«${text.length > max ? `${text.slice(0, max - 1)}…` : text}»`;
}
