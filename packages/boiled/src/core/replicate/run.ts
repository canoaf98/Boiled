// Ejecuta una réplica sobre el monorepo: expande los destinos de cada
// archivo, aplica el motor a cada uno, registra los cambios en el plan y
// escribe el informe. Lo comparten `mod replicate` y `mod run`.
import type { CommandContext } from '../command.ts';
import { UserError } from '../errors.ts';
import { createFilter } from '../filter.ts';
import { CLI } from '../help.ts';
import { plural } from '../output.ts';
import { toPosix } from '../paths.ts';
import { globFiles } from '../targets.ts';
import { applyReplicaFile } from './apply.ts';
import { nameVariants } from './names.ts';
import { displayTargets, expandTargets } from './pattern.ts';
import type { Replica, ReplicaStatus } from './types.ts';

/** Qué pasó con un destino. Va tal cual en `results` del JSON de `--json`. */
export interface ReplicaResult {
  /** Ruta del destino. */
  file: string;
  /** Archivo de ejemplo del que viene el cambio. */
  example: string;
  /** Nombre del destino (valor de `{name}`), si el patrón lo lleva. */
  name: string | undefined;
  /** `apply`: se aplicaría / aplicado · `done`: ya aplicado · `skip`: no aplica. */
  status: ReplicaStatus;
  /** Motivos de un `skip`. */
  reasons: string[];
  /** Observaciones ("nada que borrar"…). */
  notes: string[];
}

export interface RunReplicaOptions {
  /**
   * Comando `mod run --script …` (sin `yarn boiled`) con el que repetir la ejecución. En la pista final
   * se le añaden el `--filter` y el `--root` de esta ejecución, y `--write`.
   */
  rerun: string;
  /** `--include-example`: el archivo de ejemplo se trata como un destino más. */
  includeExample?: boolean | undefined;
  /** `--list-skipped`: la lista de "no aplican" sale entera, un archivo por línea, en vez de cortada. */
  listSkipped?: boolean | undefined;
  /**
   * Se llama cuando los destinos ya están calculados y validados, antes de imprimir nada sobre ellos.
   * `mod replicate` guarda aquí el script: si el patrón no casa con nada, no queda un script inservible.
   */
  onReady?: (() => void) | undefined;
  /** Campos extra para el JSON de `--json`. */
  extra?: Readonly<Record<string, unknown>>;
}

/** Un argumento listo para copiar y pegar en la terminal: entre comillas si lleva espacios o comodines. */
export function quoteArg(value: string): string {
  return /^[\w./@:=-]+$/.test(value) ? value : `"${value}"`;
}

/** Las opciones que acotan esta ejecución (`--filter`, `--root`), para repetirla tal cual. */
export function scopeArgs(common: { filter: readonly string[]; root: string | undefined }): string {
  const parts = common.filter.map((glob) => `--filter ${quoteArg(glob)}`);
  if (common.root !== undefined) parts.push(`--root ${quoteArg(toPosix(common.root))}`);
  return parts.map((part) => ` ${part}`).join('');
}

/** Qué pasa con el archivo de ejemplo en este monorepo (no es destino, pero se mira). */
export interface ExampleState {
  file: string;
  /** `done`: tiene el cambio (lo normal) · `apply` / `skip`: aquí no lo tiene tal como lo describe el script. */
  status: ReplicaStatus;
}

interface Pending extends ReplicaResult {
  key: string;
  text: string | undefined;
}

/** Cambia el nombre propio del destino por `<nombre>` para que los motivos iguales se agrupen. */
function neutral(reason: string, name: string | undefined): string {
  const variants = name === undefined ? undefined : nameVariants(name);
  if (variants === undefined) return reason;
  let text = reason;
  for (const value of [...new Set(Object.values(variants))].sort((a, b) => b.length - a.length)) {
    if (value.length >= 3) text = text.replaceAll(value, '<nombre>');
  }
  return shorten(text);
}

const MAX_QUOTED = 90;

/** Acorta las citas «…» DESPUÉS de neutralizar el nombre: así dos destinos con nombres de distinta longitud dan el mismo motivo. */
function shorten(reason: string): string {
  return reason.replace(/«([^»]*)»/g, (whole, inner: string) => (inner.length > MAX_QUOTED ? `«${inner.slice(0, MAX_QUOTED - 1)}…»` : whole));
}

const MAX_LISTED = 8;

function listFiles(files: readonly string[]): string {
  const shown = files.slice(0, MAX_LISTED).join(', ');
  return files.length > MAX_LISTED ? `${shown}… y ${files.length - MAX_LISTED} más` : shown;
}

/**
 * Aplica `replica` a todos sus destinos (acotados con `--filter`) y termina
 * el comando: dry-run con diff o, con `--write`, escritura. Devuelve el
 * código de salida: 0 si algún destino aplica o ya estaba aplicado (aunque
 * otros no apliquen); 1 si no aplica en ninguno.
 */
export function runReplica(ctx: CommandContext, replica: Replica, options: RunReplicaOptions): number {
  const ws = ctx.workspace();
  const plan = ctx.plan();
  const all = globFiles(ws, ['**/*']);
  const passes = createFilter(ctx.common.filter, { root: ws.root });
  const pending: Pending[] = [];
  const patterns: { example: string; targets: string; pattern: string; matched: number; selected: number }[] = [];
  const includeExample = options.includeExample === true;
  const examples: ExampleState[] = [];
  const patternLines: string[] = [];

  for (const file of replica.files) {
    const expanded = expandTargets(file.targets, all, { create: file.create !== undefined });
    // El ejemplo no es destino (se editó a mano), salvo que se pida con --include-example.
    const matches = includeExample ? expanded : expanded.filter((match) => match.file !== file.example);
    const pattern = displayTargets(file.targets);

    // Aun así se mira: en otro monorepo o en otra rama puede no tener el cambio, y hay que decirlo.
    const own = includeExample ? undefined : expanded.find((match) => match.file === file.example);
    if (own !== undefined && passes(own.file)) {
      const current = plan.read(own.file);
      const state = applyReplicaFile(file, current, { relPath: own.file, name: own.name }).status;
      // Sin el archivo de ejemplo no hay nada que decir, salvo que la réplica sea crearlo.
      if (current !== undefined || state === 'apply') examples.push({ file: own.file, status: state });
    }
    if (matches.length === 0) {
      throw new UserError(`El patrón "${pattern}" no casa con ningún archivo aparte del ejemplo (${file.example}).`, {
        hint: 'Indica dónde replicar con --to "<glob>" (o corrige "targets" en el script).',
      });
    }
    const selected = matches.filter((match) => passes(match.file));
    patterns.push({ example: file.example, targets: file.targets, pattern, matched: matches.length, selected: selected.length });
    const filtered = selected.length === matches.length ? '' : `; ${selected.length} tras --filter`;
    const counted = includeExample ? ', con el ejemplo incluido (--include-example)' : ' sin contar el ejemplo';
    patternLines.push(`Patrón ${pattern}: ${plural(matches.length, file.create === undefined ? 'archivo' : 'destino')}${counted}${filtered}.`);

    for (const match of selected) {
      const outcome = applyReplicaFile(file, plan.read(match.file), {
        relPath: match.file,
        name: match.name,
        force: ctx.common.force,
      });
      pending.push({
        file: match.file,
        example: file.example,
        name: match.name,
        status: outcome.status,
        reasons: outcome.reasons,
        notes: outcome.notes,
        key: match.key,
        text: outcome.text,
      });
    }
  }
  if (pending.length === 0) {
    throw new UserError('Ningún destino pasa el filtro.', { hint: 'Revisa el valor de --filter.' });
  }

  // Hasta aquí todo eran comprobaciones: a partir de ahora ya se informa (y `mod replicate` guarda su script).
  options.onReady?.();
  for (const line of patternLines) ctx.out.print(line);

  // Los archivos de un mismo destino van juntos: si uno no aplica, los demás no se tocan.
  if (replica.together ?? replica.files.length > 1) {
    const blocked = new Map<string, string>();
    for (const item of pending) {
      if (item.status === 'skip' && item.key !== '' && !blocked.has(item.key)) blocked.set(item.key, item.file);
    }
    for (const item of pending) {
      const culprit = blocked.get(item.key);
      if (item.status !== 'apply' || culprit === undefined) continue;
      item.status = 'skip';
      item.text = undefined;
      item.reasons = [`va junto a ${neutral(culprit, item.name)}, que no aplica (pon "together: false" en el script para separarlos)`];
      item.notes = [];
    }
  }

  for (const item of pending) {
    if (item.status !== 'apply' || item.text === undefined) continue;
    const changed = plan.exists(item.file) ? plan.modify(item.file, item.text) : plan.create(item.file, item.text) !== 'unchanged';
    if (!changed) item.status = 'done';
  }

  const results: ReplicaResult[] = pending.map(({ file, example, name, status, reasons, notes }) => ({ file, example, name, status, reasons, notes }));
  const counts = { apply: 0, done: 0, skip: 0 };
  for (const result of results) counts[result.status] += 1;

  ctx.out.print();
  // Sin nada que escribir, "todo estaba ya al día" solo es verdad si ningún destino se quedó fuera.
  const write = ctx.common.write;
  const code = ctx.finish(plan, {
    extra: { ...options.extra, patterns, counts, results, examples },
    ...(counts.skip === 0
      ? {}
      : {
          emptyMessage:
            counts.done === 0
              ? `Sin cambios: ningún destino ${write ? 'recibió' : 'recibiría'} el cambio.`
              : `Sin cambios: los destinos que aplican ya tenían el cambio; el resto no aplica.`,
        }),
  });

  ctx.out.print();
  ctx.out.print(
    `Resultado en ${plural(results.length, 'destino')}: ` +
      `${counts.apply} ${write ? (counts.apply === 1 ? 'aplicado' : 'aplicados') : counts.apply === 1 ? 'se aplicaría' : 'se aplicarían'}, ` +
      `${counts.done} ya ${counts.done === 1 ? 'aplicado' : 'aplicados'}, ` +
      `${counts.skip} no ${counts.skip === 1 ? 'aplica' : 'aplican'}.`,
  );

  const noted = new Map<string, string[]>();
  for (const result of results) {
    if (result.status === 'skip') continue;
    for (const note of result.notes) {
      const key = neutral(note, result.name);
      noted.set(key, [...(noted.get(key) ?? []), result.file]);
    }
  }
  for (const [note, files] of noted) ctx.out.print(`  Nota (${plural(files.length, 'archivo')}): ${note}.`);

  if (counts.skip > 0) {
    const groups = new Map<string, string[]>();
    for (const result of results) {
      if (result.status !== 'skip') continue;
      const key = result.reasons.map((reason) => neutral(reason, result.name)).join('; ');
      groups.set(key, [...(groups.get(key) ?? []), result.file]);
    }
    ctx.out.print();
    ctx.out.print(`No ${counts.skip === 1 ? 'aplica' : 'aplican'} (no se ${counts.skip === 1 ? 'toca' : 'tocan'}; revísa${counts.skip === 1 ? 'lo' : 'los'} a mano):`);
    const full = options.listSkipped === true;
    for (const [reason, files] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      ctx.out.print(`  ${files.length} × ${reason}`);
      if (full) for (const file of files) ctx.out.print(`      ${file}`);
      else ctx.out.print(`      ${listFiles(files)}`);
    }
    // Sin esto, "revísalos a mano" no se podría cumplir: faltarían los archivos que no caben.
    if (!full && [...groups.values()].some((files) => files.length > MAX_LISTED)) {
      ctx.out.print(`  Lista cortada a ${MAX_LISTED} archivos por motivo. Para verla entera, uno por línea: repite con --list-skipped.`);
    }
  }

  // La pista repite ESTA ejecución: mismos --filter y --root, para no aplicar más de lo que se acaba de revisar.
  const rerun = `${CLI} ${options.rerun}${scopeArgs(ctx.common)}${includeExample ? ' --include-example' : ''}`;
  const stale = examples.filter((example) => example.status !== 'done');
  if (stale.length > 0) {
    ctx.out.print();
    ctx.out.warn(
      `Aviso: ${stale.length === 1 ? 'el archivo de ejemplo' : 'los archivos de ejemplo'} (${listFiles(stale.map((example) => example.file))}) ` +
        `no ${stale.length === 1 ? 'es destino y no se toca, pero aquí no tiene' : 'son destino y no se tocan, pero aquí no tienen'} el cambio que describe el script ` +
        `(¿otro monorepo u otra rama?). Para tratarlo como un destino más: ${rerun} --include-example`,
    );
  }

  if (counts.apply > 0) {
    ctx.out.print();
    ctx.out.print(
      write
        ? 'Comprueba el resultado con: yarn typecheck && yarn test   (y revisa el diff con git diff)'
        : `Para aplicar: ${rerun} --write`,
    );
  }
  if (counts.apply === 0 && counts.done === 0) {
    ctx.out.error('El cambio no aplica en ningún destino: no se tocó nada.');
    return 1;
  }
  return code;
}
