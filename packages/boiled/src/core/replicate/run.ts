// Ejecuta una réplica sobre el monorepo: expande los destinos de cada
// archivo, aplica el motor a cada uno, registra los cambios en el plan y
// escribe el informe. Lo comparten `mod replicate` y `mod run`.
import type { CommandContext } from '../command.ts';
import { UserError } from '../errors.ts';
import { createFilter } from '../filter.ts';
import { CLI } from '../help.ts';
import { plural } from '../output.ts';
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
  /** Comando (sin `yarn boiled`) con el que repetir la ejecución; se le añade `--write` en la pista final. */
  rerun: string;
  /** Campos extra para el JSON de `--json`. */
  extra?: Readonly<Record<string, unknown>>;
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
 * código de salida: 0 si algún destino aplica o ya estaba aplicado; 1 si
 * ninguno aplica.
 */
export function runReplica(ctx: CommandContext, replica: Replica, options: RunReplicaOptions): number {
  const ws = ctx.workspace();
  const plan = ctx.plan();
  const all = globFiles(ws, ['**/*']);
  const passes = createFilter(ctx.common.filter, { root: ws.root });
  const pending: Pending[] = [];
  const patterns: { example: string; targets: string; pattern: string; matched: number; selected: number }[] = [];

  for (const file of replica.files) {
    const matches = expandTargets(file.targets, all, { create: file.create !== undefined }).filter(
      (match) => match.file !== file.example,
    );
    const pattern = displayTargets(file.targets);
    if (matches.length === 0) {
      throw new UserError(`El patrón "${pattern}" no casa con ningún archivo aparte del ejemplo (${file.example}).`, {
        hint: 'Indica dónde replicar con --to "<glob>" (o corrige "targets" en el script).',
      });
    }
    const selected = matches.filter((match) => passes(match.file));
    patterns.push({ example: file.example, targets: file.targets, pattern, matched: matches.length, selected: selected.length });
    const filtered = selected.length === matches.length ? '' : `; ${selected.length} tras --filter`;
    ctx.out.print(
      `Patrón ${pattern}: ${plural(matches.length, file.create === undefined ? 'archivo' : 'destino')} sin contar el ejemplo${filtered}.`,
    );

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
  const code = ctx.finish(plan, { extra: { ...options.extra, patterns, counts, results } });

  const write = ctx.common.write;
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
    for (const [reason, files] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      ctx.out.print(`  ${files.length} × ${reason}`);
      ctx.out.print(`      ${listFiles(files)}`);
    }
  }

  if (counts.apply > 0) {
    ctx.out.print();
    ctx.out.print(
      write
        ? 'Comprueba el resultado con: yarn typecheck && yarn test   (y revisa el diff con git diff)'
        : `Para aplicar: ${CLI} ${options.rerun} --write`,
    );
  }
  if (counts.apply === 0 && counts.done === 0) {
    ctx.out.error('El cambio no aplica en ningún destino: no se tocó nada.');
    return 1;
  }
  return code;
}
