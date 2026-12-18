// `boiled find text`: búsqueda por expresión regular, línea a línea.
// Es el "grep" del monorepo: no entiende el código, solo el texto.
import { readFileSync } from 'node:fs';
import { compileUserRegExp, defineCommand, targetOption, targetsFromContext, UsageError } from '../../core/index.ts';
import {
  contextOption,
  countOption,
  type Match,
  readContext,
  reportMatches,
  splitLines,
  withContext,
} from './shared.ts';

/** Compila la expresión del usuario. Un error de sintaxis es un error de uso. */
export function compilePattern(source: string, ignoreCase: boolean): RegExp {
  if (source === '') throw new UsageError('La expresión regular no puede estar vacía.');
  try {
    // `g` para encontrar todas las coincidencias de cada línea. Se compila en
    // modo Unicode cuando se puede, para que `\p{Lu}` o `\p{L}` funcionen.
    return compileUserRegExp(source, ignoreCase ? 'gi' : 'g');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UsageError(
      `La expresión regular "${source}" no es válida: ${reason}`,
      'Para buscar un carácter especial tal cual, escápalo: "console\\.log".',
    );
  }
}

/** Busca `pattern` en un texto y devuelve una coincidencia por aparición. */
export function searchText(file: string, text: string, pattern: RegExp, context = 0): Match[] {
  const matches: Match[] = [];
  const lines = splitLines(text);
  lines.forEach((line, index) => {
    pattern.lastIndex = 0;
    for (;;) {
      const found = pattern.exec(line);
      if (found === null) break;
      if (found[0] === '') {
        // Una coincidencia vacía (p. ej. con `x*`) no aporta nada y, sin
        // avanzar a mano, el bucle no terminaría nunca.
        pattern.lastIndex += 1;
        if (pattern.lastIndex > line.length) break;
        continue;
      }
      matches.push(withContext({ file, line: index + 1, column: found.index + 1, text: line }, lines, context));
    }
  });
  return matches;
}

export const commands = [
  defineCommand({
    name: 'find text',
    summary: 'Busca texto con una expresión regular.',
    usage: 'find text <regex> [--ignore-case] [--context <N>] [--count] [--target <conjunto>]',
    description:
      'Busca línea a línea en los archivos objetivo y muestra ruta:línea:columna y la línea. ' +
      'Nunca entra en node_modules ni dist. Admite clases Unicode como \\p{Lu} (una mayúscula) o \\p{L} (una letra, con tildes). ' +
      'Respeta --filter y --json.',
    positionals: [
      { name: 'regex', description: 'Expresión regular de JavaScript (sin las barras).' },
    ],
    options: {
      'ignore-case': { type: 'boolean', description: 'No distingue mayúsculas de minúsculas.', short: 'i' },
      context: contextOption,
      count: countOption,
      target: targetOption('sources'),
    },
    examples: [
      `find text "TODO|FIXME"`,
      `find text "console\\.log" --filter "user-*" --json`,
      `find text "statusCode" --context 2 --target handlers`,
      `find text "jsonResponse" --count`,
    ],
    writes: false,
    run(ctx) {
      const pattern = compilePattern(ctx.args.positional(0), ctx.args.flag('ignore-case'));
      const context = readContext(ctx);

      const ws = ctx.workspace();
      const files = targetsFromContext(ctx, 'sources');
      const matches: Match[] = [];
      for (const file of files) {
        matches.push(...searchText(file, readFileSync(ws.abs(file), 'utf8'), pattern, context));
      }

      reportMatches(ctx, matches, {
        count: ctx.args.flag('count'),
        what: `el patrón "${pattern.source}"`,
        searched: files.length,
      });
    },
  }),
];
