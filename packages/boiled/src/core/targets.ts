import fg from 'fast-glob';
import type { OptionSpec } from './args.ts';
import type { CommandContext } from './command.ts';
import { UsageError } from './errors.ts';
import { fileExists } from './fs.ts';
import { createFilter, unmatchedFilters } from './filter.ts';
import { toPosix } from './paths.ts';
import type { Workspace } from './workspace.ts';
import { discoverLambdas, discoverUnits } from './discovery.ts';

/** Directorios que nunca se recorren. */
export const DEFAULT_IGNORE: readonly string[] = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/.git/**',
];

/** Qué conjunto de archivos ataca un comando. */
export const TARGET_KINDS = [
  'handlers',
  'tests',
  'lambdas',
  'webs',
  'packages',
  'sources',
  'package-json',
] as const;

/**
 * Los conjuntos que tienen código TypeScript: todos menos `package-json`.
 * Es lo que ofrecen los comandos que ENTIENDEN el código (find function,
 * mod rename-function, imports, mod run…): en un package.json no hay nada que analizar.
 */
export const CODE_TARGET_KINDS = TARGET_KINDS.filter((kind) => kind !== 'package-json');

/**
 * - `handlers`: el `index.ts` de cada lambda.
 * - `tests`: el `index.test.ts` de cada lambda (solo los que existen).
 * - `lambdas` / `webs` / `packages`: todo el TypeScript (`.ts`, `.tsx`) de ese directorio.
 * - `sources`: la suma de los tres anteriores.
 * - `package-json`: el `package.json` de cada lambda, web y paquete.
 */
export type TargetKind = (typeof TARGET_KINDS)[number];

export function isTargetKind(value: string): value is TargetKind {
  return (TARGET_KINDS as readonly string[]).includes(value);
}

/** Valida el valor de una opción `--target`. */
export function parseTargetKind(value: string): TargetKind {
  if (!isTargetKind(value)) {
    throw new UsageError(
      `--target "${value}" no es válido.`,
      `Valores posibles: ${TARGET_KINDS.join(', ')}.`,
    );
  }
  return value;
}

export interface ResolveOptions {
  /** Valores de `--filter` (`ctx.common.filter`). */
  filter?: readonly string[];
  /** Globs extra que se ignoran, además de `DEFAULT_IGNORE` y `config.exclude`. */
  ignore?: readonly string[];
}

/**
 * Busca archivos por glob dentro de la raíz. Devuelve rutas relativas con `/`,
 * ordenadas y sin repetidos. Aplica `--filter`, `DEFAULT_IGNORE` y `config.exclude`.
 *
 * @example
 * globFiles(ws, ['lambdas/**\/*.ts'], { filter: ctx.common.filter });
 */
export function globFiles(
  ws: Workspace,
  patterns: readonly string[],
  options: ResolveOptions = {},
): string[] {
  const passes = createFilter(options.filter, { root: ws.root });
  const found = fg.sync([...patterns], {
    cwd: ws.root,
    dot: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: [...DEFAULT_IGNORE, ...ws.config.exclude, ...(options.ignore ?? [])],
  });
  return [...new Set(found.map(toPosix))].filter(passes).sort((a, b) => a.localeCompare(b, 'en'));
}

const TS_GLOB = '**/*.{ts,tsx}';
const TS_IGNORE = ['**/*.d.ts'];

function sourcesOf(ws: Workspace, dirs: readonly string[], options: ResolveOptions): string[] {
  return globFiles(
    ws,
    dirs.map((dir) => `${dir}/${TS_GLOB}`),
    { ...options, ignore: [...TS_IGNORE, ...(options.ignore ?? [])] },
  );
}

/**
 * Resuelve los archivos objetivo de un comando: rutas relativas a la raíz,
 * con `/`, ordenadas. Es la forma estándar de aplicar `--filter`.
 *
 * @example
 * const files = resolveTargets(ctx.workspace(), 'handlers', { filter: ctx.common.filter });
 */
export function resolveTargets(
  ws: Workspace,
  kind: TargetKind,
  options: ResolveOptions = {},
): string[] {
  const { lambdasDir, websDir, packagesDir } = ws.config;
  const passes = createFilter(options.filter, { root: ws.root });
  const notExcluded = createFilter([...ws.config.exclude, ...(options.ignore ?? [])].map((p) => `!${p}`));
  const keep = (relPath: string): boolean => passes(relPath) && notExcluded(relPath);

  switch (kind) {
    case 'handlers':
      return discoverLambdas(ws)
        .map((lambda) => lambda.handlerPath)
        .filter(keep);
    case 'tests':
      return discoverLambdas(ws)
        .filter((lambda) => lambda.hasTest)
        .map((lambda) => lambda.testPath)
        .filter(keep);
    case 'lambdas':
      return sourcesOf(ws, [lambdasDir], options);
    case 'webs':
      return sourcesOf(ws, [websDir], options);
    case 'packages':
      return sourcesOf(ws, [packagesDir], options);
    case 'sources':
      return sourcesOf(ws, [lambdasDir, websDir, packagesDir], options);
    case 'package-json':
      return discoverUnits(ws)
        .map((unit) => `${unit.relDir}/package.json`)
        .filter((relPath) => fileExists(ws.abs(relPath)))
        .filter(keep);
  }
}

/**
 * Opción `--target` estándar para los comandos `mod` que dejan elegir sobre
 * qué archivos actuar. Úsala en `options: { target: targetOption('handlers') }`.
 * Si el comando analiza TypeScript, pasa `CODE_TARGET_KINDS` para no ofrecer `package-json`.
 */
export function targetOption(defaultKind: TargetKind, kinds: readonly TargetKind[] = TARGET_KINDS): OptionSpec {
  return {
    type: 'string',
    valueName: 'conjunto',
    description: 'Sobre qué archivos actuar.',
    choices: kinds,
    default: defaultKind,
  };
}

/**
 * Archivos objetivo de un comando según sus opciones `--target` (si la
 * declara) y `--filter`. `fallback` se usa cuando no hay `--target`.
 *
 * @example
 * const files = targetsFromContext(ctx, 'handlers');
 */
export function targetsFromContext(ctx: CommandContext, fallback: TargetKind): string[] {
  const kind = parseTargetKind(ctx.args.string('target') ?? fallback);
  return resolveTargets(ctx.workspace(), kind, { filter: ctx.common.filter });
}

/**
 * Avisa (por stderr) de cada valor de `--filter` que no coincide con ningún
 * archivo del monorepo. Sin el aviso, un filtro mal escrito solo se nota
 * porque el comando dice "0 resultados" y sale con 0.
 */
export function warnUnmatchedFilters(ctx: CommandContext): void {
  const patterns = ctx.common.filter;
  if (patterns.every((pattern) => pattern.trim() === '' || pattern.trim().startsWith('!'))) return;
  let ws: Workspace;
  try {
    ws = ctx.workspace();
  } catch {
    return; // Sin raíz no hay nada que comprobar: el propio comando dará el error.
  }
  const all = fg
    .sync('**/*', { cwd: ws.root, dot: true, onlyFiles: true, followSymbolicLinks: false, ignore: [...DEFAULT_IGNORE] })
    .map(toPosix);
  for (const pattern of unmatchedFilters(patterns, all, { root: ws.root })) {
    ctx.out.warn(
      `Aviso: --filter "${toPosix(pattern)}" no coincide con ningún archivo del monorepo. Las rutas de --filter son relativas a la raíz (${toPosix(ws.root)}).`,
    );
  }
}
