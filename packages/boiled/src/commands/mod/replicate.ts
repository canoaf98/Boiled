// Aprende un cambio hecho a mano en un archivo de ejemplo, lo guarda como
// script en codemods/ y lo replica en los archivos hermanos.
import path from 'node:path';
import {
  assertKebabName,
  CLI,
  defineCommand,
  fileExists,
  globFiles,
  isInside,
  plural,
  type Replica,
  type ReplicaFile,
  type ReplicaPosition,
  splitWords,
  toKebabCase,
  toLf,
  toPosix,
  UsageError,
  UserError,
} from '../../core/index.ts';
import { readFileChange } from '../../core/replicate/git.ts';
import { learnFile } from '../../core/replicate/learn.ts';
import { alignTargets, displayTargets, inferCreateTargets, inferTargets, NAME_SLOT } from '../../core/replicate/pattern.ts';
import { isUntouchedScript, renderReplicaScript } from '../../core/replicate/render.ts';
import { runReplica } from '../../core/replicate/run.ts';

/** Resumen en palabras de lo aprendido de un archivo: "3 pasos (1 import, 2 por anclas de texto)". */
export function describeLearned(file: ReplicaFile): string {
  if (file.create !== undefined) return `archivo nuevo (${plural(file.create.filter((line) => line !== '').length, 'línea')})`;
  if (file.json !== undefined) return `${plural(file.json.length, 'clave')} de JSON`;
  const steps = file.steps ?? [];
  const imports = steps.filter((step) => step.kind === 'import').length;
  const positional = steps.filter((step) => step.kind === 'insert' && step.at !== undefined).length;
  const anchored = steps.length - imports - positional;
  const parts: string[] = [];
  if (imports > 0) parts.push(plural(imports, 'import'));
  if (positional > 0) parts.push(`${positional} por posición`);
  if (anchored > 0) parts.push(`${anchored} por anclas de texto`);
  return `${plural(steps.length, 'paso')} (${parts.join(', ')})`;
}

/** Nombre por defecto del script: `replica-user-create-index`. */
export function defaultScriptName(example: string, name: string | undefined): string {
  const segments = example.split('/');
  const base = (segments.at(-1) ?? '').replace(/\.[^.]+$/, '');
  const owner = name ?? segments.at(-2) ?? '';
  // Card/Card.tsx: el archivo ya se llama como su carpeta; no se repite.
  const parts = toKebabCase(base).startsWith(toKebabCase(owner)) ? [toKebabCase(base)] : [toKebabCase(owner), toKebabCase(base)];
  return ['replica', ...parts].filter((part) => part !== '').join('-');
}

const POSITIONS = ['start', 'end', 'before-return', 'after-imports'] as const satisfies readonly ReplicaPosition[];

const POSITION_LABEL: Readonly<Record<ReplicaPosition, string>> = {
  start: 'al principio',
  end: 'al final',
  'before-return': 'antes del return final',
  'after-imports': 'tras los imports',
};

const quoteArg = (value: string): string => (/^[\w./@:=-]+$/.test(value) ? value : `"${value}"`);

export const commands = [
  defineCommand({
    name: 'mod replicate',
    summary: 'Aprende un cambio hecho a mano en un archivo y lo replica en sus hermanos.',
    usage:
      'mod replicate --from <archivo>... [--base <ref> | --commit <sha>] [--to <glob>] [--name <nombre>] [--at <posición>] [--no-names] [--text-only] [--only-script]',
    description:
      `Edita a mano UN archivo de ejemplo (sin hacer commit) y pásalo con --from. Boiled compara el archivo con su versión en git (HEAD), ` +
      `deduce de su ruta el patrón de archivos hermanos (lambdas/user-create/index.ts → lambdas/*/index.ts), guarda el cambio como script en ` +
      `<codemodsDir>/<nombre>.ts y enseña el diff que tendría cada destino. Con --write lo aplica. ` +
      `El script son datos legibles (qué se busca, qué se pone, con qué anclas): ábrelo, retócalo y vuelve a ejecutarlo con "${CLI} mod run --script". ` +
      `El script se guarda SIEMPRE, también en el dry-run (los destinos solo cambian con --write); si ya existe con otro contenido hace falta --force u otro --name. ` +
      `El nombre propio del ejemplo (user-create, userCreate, UserCreate, user_create, USER_CREATE) se cambia en cada destino por el suyo. ` +
      `Cada destino acaba en "se aplicaría", "ya aplicado" o "no aplica" (con el motivo): ante la duda no se toca. ` +
      `Un archivo de ejemplo nuevo (sin versión en git) se crea en cada directorio hermano; un .json se replica clave a clave. ` +
      `Varios --from (p. ej. index.ts e index.test.ts) van juntos: si en un destino uno no aplica, los demás tampoco se tocan.`,
    options: {
      from: {
        type: 'string',
        multiple: true,
        required: true,
        description: 'Archivo de ejemplo que editaste a mano (ruta desde el directorio actual o desde la raíz).',
        valueName: 'archivo',
      },
      base: { type: 'string', description: 'Referencia de git con la que comparar el ejemplo. Por defecto, HEAD.', valueName: 'ref' },
      commit: { type: 'string', description: 'Toma el cambio que ese commit hizo en el ejemplo, en vez del cambio sin confirmar.', valueName: 'sha' },
      to: {
        type: 'string',
        multiple: true,
        description: `Patrón de destinos en vez del deducido, p. ej. "lambdas/order-*/index.ts"; ${NAME_SLOT} marca el nombre. Con varios --from, uno por cada uno.`,
        valueName: 'glob',
      },
      name: { type: 'string', description: 'Nombre del script en kebab-case. Por defecto se deriva del ejemplo.', valueName: 'nombre' },
      at: {
        type: 'string',
        description:
          'Desempata una inserción que en el ejemplo cae en varias posiciones a la vez (p. ej. al principio = antes del return): se queda con esta.',
        valueName: 'posición',
        choices: POSITIONS,
      },
      'no-names': { type: 'boolean', description: 'No generaliza el nombre del ejemplo: el texto se copia tal cual.' },
      'text-only': { type: 'boolean', description: 'Aprende todo como texto con anclas, sin pasos por estructura (import, posición).' },
      'only-script': { type: 'boolean', description: 'Solo aprende y guarda el script; no calcula ni toca los destinos.' },
    },
    examples: [
      'mod replicate --from lambdas/user-create/index.ts',
      'mod replicate --from lambdas/user-create/index.ts --write',
      'mod replicate --from lambdas/user-create/index.ts --from lambdas/user-create/index.test.ts --name add-request-id',
      `mod replicate --from lambdas/user-create/package.json --filter "user-*"`,
      `mod replicate --from webs/admin/src/components/Card/Card.tsx --to "webs/*/src/components/*/*.tsx"`,
      'mod replicate --from lambdas/user-create/index.ts --commit a1b2c3d --only-script',
      'mod run --script codemods/add-request-id.ts --write',
    ],
    writes: true,
    run(ctx) {
      const ws = ctx.workspace();
      const base = ctx.args.string('base');
      const commit = ctx.args.string('commit');
      if (base !== undefined && commit !== undefined) throw new UsageError('--base y --commit no se pueden usar a la vez.');
      const scriptNameArg = ctx.args.string('name');
      if (scriptNameArg !== undefined) assertKebabName(scriptNameArg, 'réplica');
      const noNames = ctx.args.flag('no-names');
      const textOnly = ctx.args.flag('text-only');
      const prefer = ctx.args.string('at') as ReplicaPosition | undefined;

      // Las rutas valen desde donde estés o desde la raíz del monorepo.
      const examples: string[] = [];
      for (const value of ctx.args.list('from')) {
        if (value.trim() === '') throw new UsageError('--from no puede estar vacío.');
        const fromCwd = path.resolve(ctx.cwd, value);
        // Con --root, una ruta que existe desde aquí pero queda fuera de esa raíz se toma desde la raíz.
        const example = ws.rel(fileExists(fromCwd) && isInside(ws.root, fromCwd) ? fromCwd : path.resolve(ws.root, value));
        if (!examples.includes(example)) examples.push(example);
      }
      const to = ctx.args.list('to');
      if (to.length > 0 && to.length !== examples.length) {
        throw new UsageError(
          `Hay ${plural(examples.length, 'archivo')} en --from y ${to.length} --to: con --to hace falta uno por cada --from, en el mismo orden.`,
        );
      }

      const all = globFiles(ws, ['**/*']);
      const files: ReplicaFile[] = [];
      let against = 'HEAD';
      let exampleName: string | undefined;

      examples.forEach((example, index) => {
        const change = readFileChange(ws.root, example, { base, commit });
        against = change.against;
        const given = to[index];
        let targets: string;
        let name: string | undefined;
        if (given !== undefined) {
          ({ targets, name } = alignTargets(given, example));
          if (name === undefined && !noNames) {
            ctx.out.warn(
              `Aviso: no se sabe qué parte de --to "${given}" es el nombre de cada destino, así que los nombres no se generalizan. ` +
                `Márcala con ${NAME_SLOT}: --to "lambdas/${NAME_SLOT}/index.ts".`,
            );
          }
        } else {
          const inferred = change.before === undefined ? inferCreateTargets(example, all) : inferTargets(example, all);
          if (inferred === undefined) {
            throw new UserError(
              `No se pudo deducir dónde replicar "${example}": ningún directorio hermano tiene un archivo en esa misma ruta.`,
              { hint: `Dilo tú con --to "<glob>", p. ej. --to "lambdas/${NAME_SLOT}/index.ts".` },
            );
          }
          ({ targets, name } = inferred);
        }

        const learned = learnFile({ example, before: change.before, after: change.after, targets, name: noNames ? undefined : name, textOnly });
        // Una inserción que en el ejemplo cae en varias posiciones a la vez: --at elige; si no, se avisa.
        for (const step of learned.file.steps ?? []) {
          if (step.kind !== 'insert' || !Array.isArray(step.at)) continue;
          if (prefer !== undefined && step.at.includes(prefer)) {
            step.at = prefer;
            continue;
          }
          const labels = step.at.map((position) => `«${POSITION_LABEL[position]}» (${position})`).join(' y ');
          learned.warnings.push(
            `en ${example}, ${labels} de ${step.in ?? 'el archivo'} son el mismo sitio. Donde no coincidan, el destino no se toca. ` +
              `Para elegir una, repite con --at ${step.at[0] ?? 'start'} (o edita "at" en el script).`,
          );
        }
        files.push(learned.file);

        const origin = change.before === undefined ? `no existe en ${change.against}: es un archivo nuevo` : `comparado con ${change.against}`;
        ctx.out.print(`Aprendido de ${example} (${origin}): ${describeLearned(learned.file)}.`);
        for (const warning of learned.warnings) ctx.out.warn(`Aviso: ${warning}`);
        if (name !== undefined && !noNames) {
          exampleName ??= name;
          ctx.out.print(
            learned.generalized === 0
              ? `  Nombre del ejemplo: "${name}" (no aparece en el cambio: se copia igual en todos los destinos).`
              : `  Nombre del ejemplo: "${name}" (${plural(learned.generalized, 'aparición convertida en marcador', 'apariciones convertidas en marcadores')}).`,
          );
          if (learned.generalized > 0 && (splitWords(name).length === 1 || name.length < 4)) {
            ctx.out.warn(
              `Aviso: "${name}" es un nombre de una sola palabra: cualquier "${name.toLowerCase()}" suelto del cambio se trata como el nombre. ` +
                `Revisa los marcadores del script, o repite con --no-names.`,
            );
          }
        }
      });

      const replica: Replica = { kind: 'replica', ...(files.length > 1 ? { together: true } : {}), files };

      // El script se guarda siempre (también en el dry-run): es el resultado de aprender.
      const first = examples[0] ?? '';
      const scriptName = scriptNameArg ?? defaultScriptName(first, exampleName);
      const scriptPath = `${ws.config.codemodsDir}/${scriptName}.ts`;
      const command = [
        'mod replicate',
        ...examples.map((example) => `--from ${quoteArg(example)}`),
        ...(base === undefined ? [] : [`--base ${quoteArg(base)}`]),
        ...(commit === undefined ? [] : [`--commit ${quoteArg(commit)}`]),
        ...to.map((glob) => `--to ${quoteArg(glob)}`),
        ...(prefer === undefined ? [] : [`--at ${prefer}`]),
        ...(noNames ? ['--no-names'] : []),
        ...(textOnly ? ['--text-only'] : []),
        ...(scriptNameArg === undefined ? [] : [`--name ${scriptNameArg}`]),
      ].join(' ');
      const content = renderReplicaScript(replica, { name: scriptName, scriptPath, command, against, exampleName });

      const scriptPlan = ctx.plan();
      const existing = scriptPlan.read(scriptPath);
      let saved: 'created' | 'unchanged' | 'overwritten' = 'created';
      if (existing !== undefined) {
        saved = toLf(existing) === content ? 'unchanged' : 'overwritten';
        // Un script que nadie ha tocado desde que se generó se puede regenerar; uno retocado, no.
        if (saved === 'overwritten' && !ctx.common.force && !isUntouchedScript(toLf(existing))) {
          throw new UserError(`El script "${scriptPath}" ya existe con otro contenido (¿lo retocaste, o es de otro cambio?). No se sobrescribe.`, {
            hint:
              `Para ejecutar el que ya tienes: ${CLI} mod run --script ${scriptPath}\n` +
              `       Para guardar este cambio aparte: añade --name <otro-nombre>. Para sustituirlo: añade --force.`,
          });
        }
      }
      if (saved !== 'unchanged') {
        scriptPlan.upsert(scriptPath, content);
        scriptPlan.apply();
      }
      const label = { created: 'guardado', unchanged: 'ya guardado, sin cambios', overwritten: 'actualizado' }[saved];
      ctx.out.print(`Script ${label}: ${toPosix(scriptPath)}`);

      if (ctx.args.flag('only-script')) {
        for (const file of files) ctx.out.print(`Patrón ${displayTargets(file.targets)} (sin calcular destinos: --only-script).`);
        ctx.out.print(`\nÁbrelo, retócalo si hace falta y ejecútalo con:\n  ${CLI} mod run --script ${scriptPath}`);
        ctx.out.data({ script: scriptPath, saved, replica });
        return 0;
      }
      return runReplica(ctx, replica, { rerun: `mod run --script ${scriptPath}`, extra: { script: scriptPath } });
    },
  }),
];
