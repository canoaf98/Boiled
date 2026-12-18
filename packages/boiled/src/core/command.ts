import { type Args, COMMON_OPTIONS, type CommonOptions, type OptionSpecs, parseCommandLine, type PositionalSpec } from './args.ts';
import { ExitCode } from './errors.ts';
import { createOutput, type Output, type Writer } from './output.ts';
import { ChangePlan, conflictError, describeSummary } from './plan.ts';
import { openWorkspace, type Workspace } from './workspace.ts';

/**
 * Definición de un comando. Cada módulo de `commands/` exporta una lista:
 * `export const commands = [defineCommand({ ... })]`.
 */
export interface CommandDef {
  /** Nombre completo tal y como se escribe: `new lambda`, `mod add-import`, `list`. */
  name: string;
  /** Una línea para el listado de `boiled --help`. */
  summary: string;
  /** Sintaxis, sin el prefijo `boiled`: `new lambda <nombre>`. */
  usage: string;
  /** Explicación más larga para `boiled <comando> --help`. */
  description?: string;
  positionals?: readonly PositionalSpec[];
  /** Opciones propias. Las transversales (`--root`, `--write`…) ya vienen dadas. */
  options?: OptionSpecs;
  /** Ejemplos completos, sin el prefijo `boiled`. */
  examples?: readonly string[];
  /** `true` si el comando puede escribir archivos (y por tanto usa `--write`). */
  writes: boolean;
  /** Devuelve el código de salida; `void` equivale a 0. Los errores se lanzan con `UserError`. */
  run(ctx: CommandContext): Promise<number | void> | number | void;
}

/** Todo lo que un comando necesita. Nunca uses `process.cwd()` ni `console.log` directamente. */
export interface CommandContext {
  readonly command: CommandDef;
  /** Opciones y posicionales propios del comando. */
  readonly args: Args;
  /** Opciones transversales: `root`, `filter`, `write`, `force`, `summary`, `json`. */
  readonly common: CommonOptions;
  /** Salida: `out.print` para personas, `out.data` para `--json`. */
  readonly out: Output;
  /** Directorio desde el que se lanzó el comando. */
  readonly cwd: string;
  /** El monorepo (raíz + config). Se resuelve la primera vez que se pide; lanza si no hay raíz. */
  workspace(): Workspace;
  /** Plan de cambios nuevo, con `--force` ya aplicado. Por defecto sobre la raíz del monorepo. */
  plan(root?: string): ChangePlan;
  /**
   * Cierra el comando: imprime el dry-run o aplica con `--write`. Devuelve el código de salida.
   * `extra` añade campos propios del comando al documento de `--json`; `emptyMessage` cambia la frase de "sin cambios".
   */
  finish(plan: ChangePlan, options?: { extra?: Readonly<Record<string, unknown>>; emptyMessage?: string }): number;
}

/**
 * Declara un comando. Solo comprueba que no pise opciones transversales;
 * existe sobre todo para que TypeScript valide la forma del objeto.
 */
export function defineCommand(def: CommandDef): CommandDef {
  for (const name of Object.keys(def.options ?? {})) {
    if (name in COMMON_OPTIONS) {
      throw new Error(`El comando "${def.name}" no puede redefinir la opción transversal --${name}.`);
    }
  }
  return def;
}

export interface FinishOptions {
  out: Output;
  /** Valor de `--write`. */
  write: boolean;
  /** Valor de `--summary`. */
  summaryOnly?: boolean;
  /** Campos propios del comando que se suman al JSON de `--json` (p. ej. un informe). */
  extra?: Readonly<Record<string, unknown>> | undefined;
  /** Qué decir si el plan está vacío. Por defecto, "Sin cambios: todo estaba ya al día." */
  emptyMessage?: string | undefined;
}

/**
 * Final estándar de cualquier comando que escribe:
 * - sin cambios: lo dice y sale con 0;
 * - con conflictos: los muestra y lanza `UserError` sin escribir nada;
 * - sin `--write`: imprime el dry-run (lista + diffs) y cómo aplicarlo;
 * - con `--write`: escribe e imprime el resumen.
 * Con `--json` emite `{ dryRun, applied, summary, changes }` más los campos de `extra`.
 */
export function finishPlan(plan: ChangePlan, options: FinishOptions): number {
  const { out, write } = options;
  const conflicts = plan.conflicts();
  const summary = plan.summary();
  const applied = write && conflicts.length === 0 && !plan.isEmpty();
  out.data({ dryRun: !write, applied, ...plan.toJSON(), ...options.extra });

  if (plan.isEmpty()) {
    out.print(options.emptyMessage ?? 'Sin cambios: todo estaba ya al día.');
    return ExitCode.Ok;
  }

  out.print(plan.render({ color: out.color, summaryOnly: options.summaryOnly ?? false }));
  out.print();
  if (conflicts.length > 0) throw conflictError(conflicts);

  if (write) {
    plan.apply();
    out.print(`Hecho: ${describeSummary(summary)}.`);
  } else {
    out.print(`Simulación (dry-run): ${describeSummary(summary)}. No se escribió nada.`);
    out.print('Repite el comando con --write para aplicar los cambios.');
  }
  return ExitCode.Ok;
}

export interface ContextIo {
  cwd?: string | undefined;
  stdout?: Writer | undefined;
  stderr?: Writer | undefined;
  color?: boolean | undefined;
}

/**
 * Parsea `argv` (lo que va DESPUÉS del nombre del comando) y construye el
 * contexto. Lo usa el CLI; en pruebas es más cómodo `runCommand`.
 */
export function createContext(command: CommandDef, argv: readonly string[], io: ContextIo = {}): CommandContext {
  const { args, common } = parseCommandLine(argv, {
    options: command.options,
    positionals: command.positionals,
  });
  const cwd = io.cwd ?? process.cwd();
  const out = createOutput({
    json: common.json,
    color: io.color ?? false,
    ...(io.stdout === undefined ? {} : { stdout: io.stdout }),
    ...(io.stderr === undefined ? {} : { stderr: io.stderr }),
  });

  let workspace: Workspace | undefined;
  const ctx: CommandContext = {
    command,
    args,
    common,
    out,
    cwd,
    workspace: () => {
      workspace ??= openWorkspace({ cwd, root: common.root });
      return workspace;
    },
    plan: (root) => new ChangePlan(root ?? ctx.workspace().root, { force: common.force }),
    finish: (plan, options) =>
      finishPlan(plan, { out, write: common.write, summaryOnly: common.summary, extra: options?.extra, emptyMessage: options?.emptyMessage }),
  };
  return ctx;
}
