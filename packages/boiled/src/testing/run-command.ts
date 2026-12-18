import { type CliIo, runCli } from '../app.ts';

export interface RunOptions {
  /** Directorio de trabajo del comando; normalmente `repo.root`. */
  cwd: string;
  /** Registro alternativo de comandos (casi nunca hace falta). */
  registry?: CliIo['registry'];
}

export interface RunResult {
  /** Código de salida: 0 si todo fue bien. */
  code: number;
  stdout: string;
  stderr: string;
  /** Parsea stdout como JSON (para comandos lanzados con `--json`). */
  json<T = unknown>(): T;
}

/**
 * Ejecuta el CLI en proceso (sin lanzar otro Node) y captura su salida.
 * `argv` es lo que escribirías después de `yarn boiled`.
 *
 * @example
 * const res = await runCommand(['new', 'lambda', 'pagos', '--write'], { cwd: repo.root });
 * expect(res.code).toBe(0);
 * expect(repo.exists('lambdas/pagos/index.ts')).toBe(true);
 */
export async function runCommand(argv: readonly string[], options: RunOptions): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, {
    cwd: options.cwd,
    color: false,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ...(options.registry === undefined ? {} : { registry: options.registry }),
  });
  return {
    code,
    stdout,
    stderr,
    json: <T>() => JSON.parse(stdout) as T,
  };
}
