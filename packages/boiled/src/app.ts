import { commandNames, loadAllCommands, loadCommand, registry, type RegistryEntry } from './commands/index.ts';
import {
  createContext,
  createOutput,
  ExitCode,
  isUserError,
  renderCommandHelp,
  renderGlobalHelp,
  renderGroupHelp,
  UsageError,
  CLI,
  usesFilter,
  warnUnmatchedFilters,
  type Writer,
} from './core/index.ts';

/** Versión del CLI que imprime `boiled --version`. */
export const VERSION = '0.0.0';

export interface CliIo {
  /** Directorio de trabajo. Por defecto `process.cwd()`. */
  cwd?: string;
  /** Destino de stdout. Por defecto `process.stdout`. */
  stdout?: Writer;
  /** Destino de stderr. Por defecto `process.stderr`. */
  stderr?: Writer;
  /** Colores ANSI. Por defecto desactivados. */
  color?: boolean;
  /** Registro alternativo de comandos (para pruebas). */
  registry?: readonly RegistryEntry[];
}

const HELP_FLAGS = new Set(['--help', '-h']);

function isHelp(token: string | undefined): boolean {
  return token !== undefined && HELP_FLAGS.has(token);
}

/**
 * Ejecuta el CLI en proceso y devuelve el código de salida. No llama a
 * `process.exit` ni lee `process.cwd()` si se le pasa `io.cwd`, así que
 * se puede usar tal cual en las pruebas.
 *
 * `argv` son los argumentos sin `node` ni el script: `['new', 'lambda', 'hola']`.
 */
export async function runCli(argv: readonly string[], io: CliIo = {}): Promise<number> {
  const entries = io.registry ?? registry;
  const out = createOutput({
    ...(io.stdout === undefined ? {} : { stdout: io.stdout }),
    ...(io.stderr === undefined ? {} : { stderr: io.stderr }),
  });

  try {
    const [first, second, ...rest] = argv;

    if (first === '--version' || first === '-v') {
      out.print(VERSION);
      return ExitCode.Ok;
    }
    if (first === undefined || isHelp(first) || (first === 'help' && second === undefined)) {
      out.print(renderGlobalHelp(await loadAllCommands(entries)));
      return ExitCode.Ok;
    }
    // "boiled help new lambda" equivale a "boiled new lambda --help".
    if (first === 'help') {
      return await runCli([second, ...rest, '--help'].filter((token) => token !== undefined), io);
    }
    if (first.startsWith('-')) {
      throw new UsageError(
        `Opción desconocida: ${first}.`,
        `Las opciones van después del comando: ${CLI} <comando> [opciones].`,
      );
    }

    const names = commandNames(entries);
    const twoWords = second === undefined ? undefined : `${first} ${second}`;
    const name = twoWords !== undefined && names.includes(twoWords) ? twoWords : names.includes(first) ? first : undefined;

    if (name === undefined) {
      const subcommands = names.filter((candidate) => candidate.startsWith(`${first} `));
      if (subcommands.length === 0) {
        throw new UsageError(`Comando desconocido: "${first}".`, `Mira los comandos disponibles con: ${CLI} --help`);
      }
      if (second === undefined || isHelp(second)) {
        out.print(renderGroupHelp(first, await loadAllCommands(entries)));
        // Pedir ayuda es correcto; quedarse a medias ("boiled new") es un error de uso.
        return isHelp(second) ? ExitCode.Ok : ExitCode.Usage;
      }
      throw new UsageError(
        `"${first}" no tiene el subcomando "${second}".`,
        `Disponibles: ${subcommands.map((candidate) => candidate.slice(first.length + 1)).join(', ')}.`,
      );
    }

    const command = await loadCommand(name, entries);
    if (command === undefined) {
      throw new Error(`El módulo registrado para "${name}" no exporta ese comando.`);
    }
    const commandArgv = name === first ? argv.slice(1) : argv.slice(2);
    const ctx = createContext(command, commandArgv, io);
    if (ctx.common.help) {
      out.print(renderCommandHelp(command));
      return ExitCode.Ok;
    }
    // Los comandos que crean cosas (new, demo) no usan --filter: se avisa en vez de ignorarlo en silencio.
    if (usesFilter(command)) warnUnmatchedFilters(ctx);
    else if (ctx.common.filter.length > 0) {
      out.warn(`Aviso: "${name}" no usa --filter: crea lo que le pides por nombre. Se ignora.`);
    }
    return (await command.run(ctx)) ?? ExitCode.Ok;
  } catch (error) {
    if (isUserError(error)) {
      out.error(`Error: ${error.message}`);
      if (error.hint !== undefined) out.error(`Pista: ${error.hint}`);
      return error.exitCode;
    }
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    out.error(`Error interno (esto es un bug de Boiled):\n${detail}`);
    return ExitCode.Internal;
  }
}
