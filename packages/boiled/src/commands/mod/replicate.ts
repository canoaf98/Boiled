// Aprende un cambio hecho a mano en un archivo de ejemplo, lo guarda como
// script en codemods/ y lo replica en los archivos hermanos.
import path from 'node:path';
import {
  assertKebabName,
  CLI,
  defineCommand,
  dirExists,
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
import {
  alignTargets,
  displayTargets,
  hasControlChars,
  inferCreateTargets,
  inferTargets,
  NAME_SLOT,
  partialSegment,
  unsafeTargetsReason,
} from '../../core/replicate/pattern.ts';
import { changeFingerprint, changeOfScript, isUntouchedScript, renderReplicaScript } from '../../core/replicate/render.ts';
import { quoteArg, runReplica, scopeArgs } from '../../core/replicate/run.ts';

/** Resumen en palabras de lo aprendido de un archivo: "3 pasos (1 import, 2 por anclas de texto)". */
export function describeLearned(file: ReplicaFile): string {
  if (file.create !== undefined) {
    // Las líneas en blanco también cuentan; el '' final solo es el salto de línea con que acaba el archivo.
    const lines = file.create.at(-1) === '' ? file.create.length - 1 : file.create.length;
    return `archivo nuevo (${plural(lines, 'línea')})`;
  }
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

/**
 * La ruta del ejemplo con su grafía REAL. En Windows y macOS el disco no
 * distingue mayúsculas pero git sí: "lambdas/User-Create/index.ts" abriría el
 * archivo y, al no encontrarlo git con esas letras, parecería un archivo nuevo.
 */
export function resolveExamplePath(example: string, all: readonly string[], existsOnDisk: boolean): string {
  if (all.includes(example)) return example;
  const lower = example.toLowerCase();
  const sameLetters = all.filter((file) => file.toLowerCase() === lower);
  if (sameLetters.length === 1) return sameLetters[0] ?? example;
  if (sameLetters.length > 1) {
    throw new UserError(`"${example}" no existe con esas mayúsculas y minúsculas, y hay varios archivos que solo difieren en ellas.`, {
      hint: `Escribe la ruta exacta: ${sameLetters.join(', ')}`,
    });
  }
  if (existsOnDisk) {
    throw new UserError(`"${example}" existe en el disco, pero está en un directorio que Boiled ignora (node_modules, dist, "exclude" de la configuración…).`, {
      hint: 'El ejemplo debe ser un archivo del código del monorepo.',
    });
  }
  return example;
}

export const commands = [
  defineCommand({
    name: 'mod replicate',
    summary: 'Aprende un cambio hecho a mano en un archivo y lo replica en sus hermanos.',
    usage:
      'mod replicate --from <archivo>... [--base <ref> | --commit <sha>] [--to <glob>] [--name <nombre>] [--at <posición>] [--no-names] [--text-only] [--only-script] [--replace-script] [--list-skipped]',
    description:
      `Edita a mano UN archivo de ejemplo (sin hacer commit) y pásalo con --from. Boiled compara el archivo con su versión en git (HEAD), ` +
      `deduce de su ruta el patrón de archivos hermanos (lambdas/user-create/index.ts → lambdas/*/index.ts), guarda el cambio como script en ` +
      `<codemodsDir>/<nombre>.ts y enseña el diff que tendría cada destino. Con --write lo aplica. ` +
      `El script son datos legibles (qué se busca, qué se pone, con qué anclas): ábrelo, retócalo y vuelve a ejecutarlo con "${CLI} mod run --script". ` +
      `El script se guarda también en el dry-run (los destinos solo cambian con --write), salvo si el comando falla. ` +
      `Si ya existe y lo retocaste, o guarda otro cambio, no se pisa: hace falta --replace-script u otro --name (--force es otra cosa: sobrescribe DESTINOS que ya existen al replicar un archivo nuevo). ` +
      `El nombre propio del ejemplo (user-create, userCreate, UserCreate, user_create, USER_CREATE) se cambia en cada destino por el suyo. ` +
      `Cada destino acaba en "se aplicaría", "ya aplicado" o "no aplica" (con el motivo): ante la duda no se toca. ` +
      `Un archivo de ejemplo nuevo (sin versión en git) se crea en cada directorio hermano; un .json se replica clave a clave. ` +
      `Varios --from (p. ej. index.ts e index.test.ts) van juntos: si en un destino uno no aplica, los demás tampoco se tocan. ` +
      `Código de salida: 0 si al menos un destino recibe el cambio o ya lo tenía (aunque otros no apliquen); 1 si no aplica en NINGUNO, o si el comando falla; 2 si está mal escrito. La lista de "no aplican" enseña 8 archivos por motivo: --list-skipped la da entera.`,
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
        description:
          `Patrón de destinos en vez del deducido, p. ej. "servicios/${NAME_SLOT}/handler.ts"; ${NAME_SLOT} marca el segmento que da nombre a cada destino. ` +
          `Para replicar solo en algunos hermanos no hace falta: usa --filter "order-*". Con varios --from, uno por cada uno.`,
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
      'list-skipped': {
        type: 'boolean',
        description: 'Lista TODOS los destinos que no aplican, uno por línea (sin cortar a 8 por motivo).',
      },
      'only-script': { type: 'boolean', description: 'Solo aprende y guarda el script; no calcula ni toca los destinos.' },
      'replace-script': {
        type: 'boolean',
        description: 'Sustituye el script si ya existe retocado a mano o con otro cambio. No afecta a los destinos.',
      },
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
      // Rutas, patrones y referencias acaban en el script y en la terminal: un salto de línea nunca es intencionado.
      for (const option of ['from', 'to', 'base', 'commit'] as const) {
        const values = option === 'from' || option === 'to' ? ctx.args.list(option) : [ctx.args.string(option) ?? ''];
        if (values.some(hasControlChars)) {
          throw new UsageError(`--${option} lleva un salto de línea u otro carácter de control: no vale.`, 'Escríbelo en una sola línea, sin tabuladores.');
        }
      }
      const scriptNameArg = ctx.args.string('name');
      if (scriptNameArg !== undefined) assertKebabName(scriptNameArg, 'réplica');
      const noNames = ctx.args.flag('no-names');
      const textOnly = ctx.args.flag('text-only');
      const prefer = ctx.args.string('at') as ReplicaPosition | undefined;

      const all = globFiles(ws, ['**/*']);

      // Las rutas valen desde donde estés o desde la raíz del monorepo.
      const examples: string[] = [];
      for (const value of ctx.args.list('from')) {
        if (value.trim() === '') throw new UsageError('--from no puede estar vacío.');
        const fromCwd = path.resolve(ctx.cwd, value);
        // Error típico: pasar la carpeta de la lambda en vez del archivo que se editó.
        const folder = [fromCwd, path.resolve(ws.root, value)].find((candidate) => dirExists(candidate) && isInside(ws.root, candidate));
        if (folder !== undefined) {
          const rel = ws.rel(folder);
          const inside = all.filter((file) => file.startsWith(`${rel}/`));
          const guess = inside.find((file) => file === `${rel}/index.ts`) ?? inside.find((file) => !file.slice(rel.length + 1).includes('/')) ?? inside[0];
          throw new UsageError(
            `--from debe ser un archivo, no una carpeta: "${toPosix(value)}".`,
            guess === undefined ? 'Pasa el archivo que editaste a mano.' : `Pasa el archivo que editaste a mano, p. ej. --from ${quoteArg(guess)}`,
          );
        }
        // Con --root, una ruta que existe desde aquí pero queda fuera de esa raíz se toma desde la raíz.
        const absolute = fileExists(fromCwd) && isInside(ws.root, fromCwd) ? fromCwd : path.resolve(ws.root, value);
        const example = resolveExamplePath(ws.rel(absolute), all, fileExists(absolute));
        if (!examples.includes(example)) examples.push(example);
      }
      const to = ctx.args.list('to');
      if (to.length > 0 && to.length !== examples.length) {
        throw new UsageError(
          `Hay ${plural(examples.length, 'archivo')} en --from y ${to.length} --to: con --to hace falta uno por cada --from, en el mismo orden.`,
        );
      }

      // Los destinos están siempre dentro del monorepo: se comprueba antes de aprender nada.
      for (const glob of to) {
        const unsafe = unsafeTargetsReason(glob);
        if (unsafe !== undefined) throw new UsageError(`--to "${glob}" no vale: ${unsafe}.`);
      }

      const files: ReplicaFile[] = [];
      const changes: { example: string; before: string | undefined; after: string }[] = [];
      let against = 'HEAD';
      let exampleName: string | undefined;

      examples.forEach((example, index) => {
        const change = readFileChange(ws.root, example, { base, commit });
        against = change.against;
        changes.push({ example, before: change.before, after: change.after });
        const given = to[index];
        let targets: string;
        let name: string | undefined;
        if (given !== undefined) {
          ({ targets, name } = alignTargets(given, example));
          if (name === undefined && !noNames) {
            // --to no dice cómo se llama cada destino. Si el cambio no lleva el nombre del ejemplo, da igual;
            // si lo lleva, copiarlo tal cual dejaría el nombre de ESTE archivo en todos los demás: no se adivina.
            const inferred = change.before === undefined ? inferCreateTargets(example, all) : inferTargets(example, all);
            const own = inferred?.name ?? example.split('/').at(-2);
            const found = own === undefined ? 0 : learnFile({ example, before: change.before, after: change.after, targets, name: own, textOnly }).generalized;
            if (own !== undefined && found > 0) {
              const partial = partialSegment(given);
              const narrow =
                partial === undefined
                  ? undefined
                  : inferred === undefined
                    ? `Para replicar solo en parte de los hermanos: da en --to el patrón completo (con ${NAME_SLOT} en el segmento del nombre) y acota con --filter "${partial}".`
                    : `Para replicar solo en parte de los hermanos: quita --to (el patrón deducido es ${displayTargets(inferred.targets)}) y acota con --filter "${partial}".`;
              const mark = given.includes(NAME_SLOT)
                ? `Para usar ${NAME_SLOT} en --to, la ruta del ejemplo también debe casar con el patrón: de ahí sale cuánto vale ${NAME_SLOT} en él.`
                : `Para decir cuál es el nombre: marca con ${NAME_SLOT} el segmento entero que nombra a cada destino, p. ej. --to "servicios/${NAME_SLOT}/handler.ts".`;
              throw new UserError(
                `--to "${given}" no dice cómo se llama cada destino, y el cambio lleva el nombre del ejemplo ("${own}", ${plural(found, 'vez', 'veces')}): ` +
                  `copiado tal cual, "${own}" quedaría escrito en los demás archivos.`,
                { hint: [narrow, mark, 'Para copiar el texto tal cual, sin cambiar nombres: añade --no-names.'].filter((line) => line !== undefined).join('\n       ') },
              );
            }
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

      // El script es el resultado de aprender: se guarda también en el dry-run.
      const first = examples[0] ?? '';
      const scriptName = scriptNameArg ?? defaultScriptName(first, exampleName);
      const scriptPath = `${ws.config.codemodsDir}/${scriptName}.ts`;
      // La ruta que se imprime para "mod run" debe llevar a ESTE script. Con --root, "mod run" busca primero en la raíz.
      // Sin --root busca primero en el directorio actual: si ahí hay otro archivo con la misma ruta, se da la ruta con "../".
      const scriptAbs = path.resolve(ws.root, scriptPath);
      const shadow = path.resolve(ctx.cwd, scriptPath);
      const scriptArg =
        ctx.common.root === undefined && shadow !== scriptAbs && fileExists(shadow) ? toPosix(path.relative(ctx.cwd, scriptAbs)) : scriptPath;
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
      const change = changeFingerprint(changes);
      const content = renderReplicaScript(replica, { name: scriptName, scriptPath, command, against, exampleName, change });

      const scriptPlan = ctx.plan();
      // --force vale para los DESTINOS; el script tiene su propia opción, para no pisar unos al querer sustituir el otro.
      const existing = scriptPlan.read(scriptPath);
      let saved: 'created' | 'unchanged' | 'overwritten' = 'created';
      if (existing !== undefined) {
        const old = toLf(existing);
        saved = old === content ? 'unchanged' : 'overwritten';
        // Solo se regenera sin preguntar el script de ESTA MISMA edición que nadie ha tocado (repetir con otro --at,
        // --to, --no-names…). Uno retocado a mano, o aprendido de otra edición, es trabajo que no se puede rehacer.
        const touched = !isUntouchedScript(old);
        if (saved === 'overwritten' && !ctx.args.flag('replace-script') && (touched || changeOfScript(old) !== change)) {
          throw new UserError(
            touched
              ? `El script "${scriptPath}" ya existe y alguien lo ha retocado a mano. No se sobrescribe.`
              : `El script "${scriptPath}" ya existe y guarda OTRO cambio (se aprendió de una edición distinta a la de ahora). No se sobrescribe.`,
            {
              hint:
                `Para ejecutar el que ya tienes: ${CLI} mod run --script ${quoteArg(scriptArg)}${scopeArgs({ filter: [], root: ctx.common.root })}\n` +
                `       Para guardar este cambio aparte: añade --name <otro-nombre>. Para sustituirlo: añade --replace-script.`,
            },
          );
        }
      }
      // Se llama cuando ya se sabe que el comando no va a fallar por los destinos: una ejecución con error no deja scripts.
      const saveScript = (): void => {
        if (saved !== 'unchanged') {
          scriptPlan.upsert(scriptPath, content);
          scriptPlan.apply();
        }
        const label = { created: 'guardado', unchanged: 'ya guardado, sin cambios', overwritten: 'actualizado' }[saved];
        ctx.out.print(`Script ${label}: ${toPosix(scriptPath)}`);
      };

      const rerun = `mod run --script ${quoteArg(scriptArg)}`;
      if (ctx.args.flag('only-script')) {
        saveScript();
        for (const file of files) ctx.out.print(`Patrón ${displayTargets(file.targets)} (sin calcular destinos: --only-script).`);
        ctx.out.print(`\nÁbrelo, retócalo si hace falta y ejecútalo con:\n  ${CLI} ${rerun}${scopeArgs(ctx.common)}`);
        ctx.out.data({ script: scriptPath, saved, replica });
        return 0;
      }
      return runReplica(ctx, replica, { rerun, onReady: saveScript, listSkipped: ctx.args.flag('list-skipped'), extra: { script: scriptPath } });
    },
  }),
];
