// Piezas comunes de `find text` y `find function|import|call|export`:
// el tipo de una coincidencia y la forma de mostrarla. Así todas las
// búsquedas hablan igual: `ruta:línea:columna: texto`.
import {
  type CommandContext,
  formatTable,
  type OptionSpec,
  plural,
  stripBom,
  unitOf,
  UsageError,
  type Workspace,
} from '../../core/index.ts';

/** Una línea de contexto alrededor de una coincidencia (`--context`). */
export interface ContextLine {
  line: number;
  text: string;
}

/** Una coincidencia. `line` y `column` empiezan en 1, como en el editor. */
export interface Match {
  /** Ruta relativa a la raíz, con `/`. */
  file: string;
  line: number;
  column: number;
  /** La línea completa, sin el salto de línea. */
  text: string;
  /** Solo con `--context N`: las líneas de antes y de después. */
  before?: ContextLine[];
  after?: ContextLine[];
}

/** Resumen por lambda, web o paquete (`--count`). */
export interface UnitCount {
  /** Directorio de la unidad, p. ej. `lambdas/user-create`. */
  unit: string;
  matches: number;
  files: number;
}

/** Opción `--count`, igual en todos los comandos `find`. */
export const countOption: OptionSpec = {
  type: 'boolean',
  description: 'En vez de cada coincidencia, muestra cuántas hay por lambda, web o paquete.',
};

/** Opción `--context N`, igual en todos los comandos `find`. */
export const contextOption: OptionSpec = {
  type: 'string',
  short: 'C',
  valueName: 'N',
  description: 'Muestra N líneas antes y después de cada coincidencia.',
};

const MAX_CONTEXT = 50;
/** Las líneas larguísimas (código minificado) se recortan en pantalla, no en --json. */
const MAX_LINE_WIDTH = 240;

/** Lee `--context` y comprueba que sea un número razonable. */
export function readContext(ctx: CommandContext): number {
  const value = ctx.args.integer('context') ?? 0;
  if (value < 0 || value > MAX_CONTEXT) {
    throw new UsageError(`--context debe estar entre 0 y ${MAX_CONTEXT} (valor: ${value}).`);
  }
  return value;
}

/** Parte un texto en líneas, valga LF o CRLF. El BOM inicial no forma parte de la primera. */
export function splitLines(text: string): string[] {
  return stripBom(text).split(/\r?\n/);
}

/** Añade a una coincidencia sus líneas de contexto. `lines` son las del archivo. */
export function withContext(match: Match, lines: readonly string[], context: number): Match {
  if (context <= 0) return match;
  const pick = (from: number, to: number): ContextLine[] => {
    const picked: ContextLine[] = [];
    for (let line = Math.max(1, from); line <= Math.min(lines.length, to); line += 1) {
      picked.push({ line, text: lines[line - 1] ?? '' });
    }
    return picked;
  };
  return {
    ...match,
    before: pick(match.line - context, match.line - 1),
    after: pick(match.line + 1, match.line + context),
  };
}

/** Agrupa las coincidencias por unidad, de más a menos. */
export function countByUnit(ws: Workspace, matches: readonly Match[]): UnitCount[] {
  const groups = new Map<string, { matches: number; files: Set<string> }>();
  for (const match of matches) {
    const unit = unitOf(ws, match.file);
    const group = groups.get(unit) ?? { matches: 0, files: new Set<string>() };
    group.matches += 1;
    group.files.add(match.file);
    groups.set(unit, group);
  }
  return [...groups.entries()]
    .map(([unit, group]) => ({ unit, matches: group.matches, files: group.files.size }))
    .sort((a, b) => b.matches - a.matches || a.unit.localeCompare(b.unit, 'en'));
}

function clip(text: string): string {
  return text.length > MAX_LINE_WIDTH ? `${text.slice(0, MAX_LINE_WIDTH)}…` : text;
}

/** `N coincidencias en M archivos`. */
export function summaryLine(matches: readonly Match[]): string {
  const files = new Set(matches.map((match) => match.file)).size;
  return `${plural(matches.length, 'coincidencia')} en ${plural(files, 'archivo')}`;
}

/**
 * Pinta las coincidencias con contexto al estilo de grep: las líneas que
 * coinciden llevan `:` y las de contexto `-`; `--` separa bloques no contiguos.
 */
function renderWithContext(matches: readonly Match[]): string[] {
  const output: string[] = [];
  let lastFile: string | undefined;
  let lastLine = 0;
  const hitLines = new Map<string, Set<number>>();
  for (const match of matches) {
    const set = hitLines.get(match.file) ?? new Set<number>();
    set.add(match.line);
    hitLines.set(match.file, set);
  }

  const emitContext = (file: string, context: readonly ContextLine[]): void => {
    for (const item of context) {
      // No se repite una línea ya impresa ni se pisa una que es coincidencia.
      if (item.line <= lastLine || hitLines.get(file)?.has(item.line) === true) continue;
      output.push(`${file}-${item.line}- ${clip(item.text)}`);
      lastLine = item.line;
    }
  };

  for (const match of matches) {
    const first = match.before?.[0]?.line ?? match.line;
    if (match.file !== lastFile) {
      if (lastFile !== undefined) output.push('--');
      lastFile = match.file;
      lastLine = 0;
    } else if (first > lastLine + 1) {
      output.push('--');
    }
    emitContext(match.file, match.before ?? []);
    output.push(`${match.file}:${match.line}:${match.column}: ${clip(match.text)}`);
    lastLine = Math.max(lastLine, match.line);
    emitContext(match.file, match.after ?? []);
  }
  return output;
}

export interface ReportOptions {
  /** Valor de `--count`. */
  count: boolean;
  /** Qué se buscaba, para el mensaje de "no hay nada": `la función "handler"`. */
  what: string;
  /** Cuántos archivos se revisaron. */
  searched: number;
}

/**
 * Muestra el resultado de una búsqueda: una línea por coincidencia (o la
 * tabla de `--count`) y el resumen final. Con `--json` emite la lista.
 */
export function reportMatches(ctx: CommandContext, matches: readonly Match[], options: ReportOptions): void {
  const ws = ctx.workspace();
  const { out } = ctx;

  if (options.count) {
    const counts = countByUnit(ws, matches);
    out.data(counts);
    if (counts.length > 0) {
      out.print(
        formatTable(
          counts.map((item) => [item.unit, String(item.matches), String(item.files)]),
          ['UNIDAD', 'COINCIDENCIAS', 'ARCHIVOS'],
        ),
      );
      out.print();
    }
  } else {
    out.data(matches);
    const hasContext = matches.some((match) => match.before !== undefined || match.after !== undefined);
    const lines = hasContext
      ? renderWithContext(matches)
      : matches.map((match) => `${match.file}:${match.line}:${match.column}: ${clip(match.text)}`);
    for (const line of lines) out.print(line);
    if (lines.length > 0) out.print();
  }

  if (matches.length === 0) {
    out.print(`No se encontró ${options.what} en ${plural(options.searched, 'archivo')}.`);
  }
  out.print(`${summaryLine(matches)}.`);
}
