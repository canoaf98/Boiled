// Reemplazo de texto en masa con expresiones regulares.
import {
  compileUserRegExp,
  defineCommand,
  formatTable,
  globFiles,
  plural,
  stripBom,
  targetOption,
  targetsFromContext,
  toLf,
  UsageError,
  UserError,
} from '../../core/index.ts';

/** Archivos de bloqueo: los genera el gestor de paquetes y nunca se editan a mano. */
const LOCK_FILES: ReadonlySet<string> = new Set([
  'yarn.lock',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
]);

/** Extensiones que son binarias seguro: ni se leen. */
const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp', 'pdf', 'zip', 'gz', 'tgz', 'tar', '7z', 'rar',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3', 'mp4', 'mov', 'webm', 'wav', 'exe', 'dll', 'so', 'dylib',
  'node', 'wasm', 'bin', 'jar', 'class',
]);

/** Motivo por el que un archivo no se puede tocar, o `undefined` si se puede. */
export function protectedReason(relPath: string): string | undefined {
  const segments = relPath.split('/');
  const base = segments.at(-1) ?? '';
  if (segments.includes('node_modules')) return 'está dentro de node_modules';
  if (segments.includes('.git')) return 'está dentro de .git';
  if (LOCK_FILES.has(base)) return 'es un archivo de bloqueo de dependencias';
  const extension = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toLowerCase() : '';
  if (BINARY_EXTENSIONS.has(extension)) return 'es un archivo binario';
  return undefined;
}

/** Un texto con bytes nulos o mal decodificado no es texto UTF-8: no se toca. */
export function looksBinary(text: string): boolean {
  return text.includes('\u0000') || text.includes('�');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface ReplaceSpec {
  pattern: string;
  /** Banderas extra de la expresión (`i`, `m`, `s`, `u`). La `g` va siempre. */
  flags?: string;
  /** El patrón y el reemplazo son texto tal cual, no una expresión regular. */
  literal?: boolean;
}

/** Construye la expresión regular global. Lanza `UsageError` si no es válida. */
export function buildRegExp(spec: ReplaceSpec): RegExp {
  if (spec.pattern === '') throw new UsageError('--pattern no puede estar vacío.');
  const flags = spec.flags ?? '';
  if (!/^[gimsu]*$/.test(flags)) {
    throw new UsageError(
      `--flags "${flags}" no es válido.`,
      'Banderas admitidas: i (sin distinguir mayúsculas), m (^ y $ por línea), s (el punto incluye saltos), u (unicode).',
    );
  }
  const unique = [...new Set(`g${flags}`)].join('');
  try {
    // Igual que `find text`: modo Unicode cuando se puede, para que lo que
    // encuentra uno sea lo que reemplaza el otro.
    return compileUserRegExp(spec.literal === true ? escapeRegExp(spec.pattern) : spec.pattern, unique);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UsageError(
      `--pattern no es una expresión regular válida: ${reason}`,
      'Si buscas un texto tal cual (con puntos, paréntesis…), añade --literal.',
    );
  }
}

/** Aplica el reemplazo a un texto y cuenta cuántas coincidencias había. */
export function replaceInText(
  text: string,
  regex: RegExp,
  replacement: string,
  literal = false,
): { text: string; count: number } {
  const count = [...text.matchAll(regex)].length;
  if (count === 0) return { text, count };
  // Con --literal el reemplazo no interpreta $1, $& ni $$.
  return { text: literal ? text.replace(regex, () => replacement) : text.replace(regex, replacement), count };
}

export const commands = [
  defineCommand({
    name: 'mod replace-text',
    summary: 'Reemplaza texto con una expresión regular en muchos archivos.',
    usage:
      'mod replace-text --pattern <regex> --replacement <txt> [--ignore-case] [--flags <banderas>] [--literal] [--target <conjunto>] [--glob <glob>]',
    description:
      `Aplica String.replace con la bandera global; el reemplazo admite $1, $2…, siempre entre comillas simples (entre dobles la terminal los sustituye por nada). ` +
      `Si un valor empieza por "-", escríbelo con "=": --replacement=-1; y para borrar el texto, --replacement= (vacío). ` +
      `Con --literal el patrón y el reemplazo se toman tal cual. Con --glob eliges cualquier archivo de texto (no solo TypeScript). ` +
      `Nunca toca binarios, node_modules ni archivos de bloqueo (yarn.lock). Los saltos de línea se tratan como \\n y el archivo conserva los suyos.`,
    options: {
      pattern: { type: 'string', description: 'Expresión regular de JavaScript (sin las barras).', required: true, valueName: 'regex' },
      replacement: { type: 'string', description: 'Texto de reemplazo.', required: true, valueName: 'txt' },
      'ignore-case': { type: 'boolean', description: 'No distingue mayúsculas de minúsculas.', short: 'i' },
      flags: { type: 'string', description: 'Banderas extra de la expresión: i, m, s, u. La g va siempre.', valueName: 'banderas' },
      literal: { type: 'boolean', description: 'Patrón y reemplazo son texto tal cual, no una expresión regular.' },
      glob: {
        type: 'string',
        multiple: true,
        description: 'Archivos por glob en vez de --target, p. ej. "**/*.md".',
        valueName: 'glob',
      },
      target: targetOption('sources'),
    },
    examples: [
      `mod replace-text --pattern "Hola" --replacement "Buenas"`,
      `mod replace-text --pattern "v1/(\\w+)" --replacement 'v2/$1' --target handlers --write`,
      `mod replace-text --pattern "a.b(c)" --replacement "x" --literal --filter "user-*"`,
      `mod replace-text --pattern "^# Lambda" --replacement "# Función" --flags m --glob "**/README.md"`,
    ],
    writes: true,
    run(ctx) {
      const literal = ctx.args.flag('literal');
      const replacement = ctx.args.requireString('replacement');
      const flags = `${ctx.args.string('flags') ?? ''}${ctx.args.flag('ignore-case') ? 'i' : ''}`;
      const regex = buildRegExp({ pattern: ctx.args.requireString('pattern'), flags, literal });

      const ws = ctx.workspace();
      const globs = ctx.args.list('glob');
      const candidates =
        globs.length > 0 ? globFiles(ws, globs, { filter: ctx.common.filter }) : targetsFromContext(ctx, 'sources');
      if (candidates.length === 0) {
        throw new UserError('No hay ningún archivo que coincida.', {
          hint: 'Revisa --target, --glob y --filter.',
        });
      }

      const plan = ctx.plan();
      const replacements: { file: string; count: number }[] = [];
      const skipped: { file: string; reason: string }[] = [];
      for (const file of candidates) {
        const reason = protectedReason(file);
        if (reason !== undefined) {
          skipped.push({ file, reason });
          continue;
        }
        const original = plan.read(file);
        if (original === undefined) continue;
        if (looksBinary(original)) {
          skipped.push({ file, reason: 'no parece texto UTF-8 (¿binario?)' });
          continue;
        }
        // Se trabaja con \n y sin BOM (si no, `^` no coincide con la primera línea);
        // el plan devuelve al archivo su fin de línea y su BOM originales.
        const result = replaceInText(toLf(stripBom(original)), regex, replacement, literal);
        if (result.count === 0) continue;
        if (plan.modify(file, result.text)) replacements.push({ file, count: result.count });
      }

      for (const item of skipped) ctx.out.warn(`Aviso: se omite ${item.file}: ${item.reason}.`);

      const total = replacements.reduce((sum, item) => sum + item.count, 0);
      if (replacements.length > 0) {
        ctx.out.print(
          formatTable(
            replacements.map((item) => [item.file, plural(item.count, 'reemplazo')]),
            ['Archivo', 'Reemplazos'],
          ),
        );
        ctx.out.print(`\nTotal: ${plural(total, 'reemplazo')} en ${plural(replacements.length, 'archivo')}.\n`);
      } else {
        ctx.out.print(`El patrón no cambia nada en ${plural(candidates.length - skipped.length, 'archivo revisado', 'archivos revisados')}.`);
      }

      return ctx.finish(plan, { extra: { replacements, totalReplacements: total, skipped } });
    },
  }),
];
