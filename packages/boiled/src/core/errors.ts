/**
 * Códigos de salida del CLI. Cualquier valor distinto de 0 significa error.
 */
export const ExitCode = {
  /** Todo fue bien. */
  Ok: 0,
  /** Error de usuario: algo no existe, hay un conflicto, un nombre no vale… */
  Error: 1,
  /** El comando se escribió mal: falta un argumento, opción desconocida… */
  Usage: 2,
  /** El comando existe pero todavía no tiene implementación. */
  NotImplemented: 3,
  /** Fallo inesperado (un bug del propio CLI). */
  Internal: 70,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export interface UserErrorOptions {
  /** Código de salida del proceso. Por defecto `ExitCode.Error` (1). */
  exitCode?: number;
  /** Pista opcional que se imprime debajo del error: qué puede hacer el usuario. */
  hint?: string;
}

/**
 * Error "esperado": lo causa el usuario o el estado del repo, no un bug.
 * El CLI lo imprime sin traza y sale con `exitCode`.
 *
 * @example
 * throw new UserError('No existe la lambda "pagos".', { hint: 'Prueba: boiled list lambdas' });
 */
export class UserError extends Error {
  readonly exitCode: number;
  readonly hint: string | undefined;

  constructor(message: string, options: UserErrorOptions = {}) {
    super(message);
    this.name = 'UserError';
    this.exitCode = options.exitCode ?? ExitCode.Error;
    this.hint = options.hint;
  }
}

/** Error de uso del comando (argumentos mal escritos). Sale con código 2. */
export class UsageError extends UserError {
  constructor(message: string, hint?: string) {
    super(message, { exitCode: ExitCode.Usage, ...(hint === undefined ? {} : { hint }) });
    this.name = 'UsageError';
  }
}

/** Lo lanzan los stubs de comandos que aún no están implementados. Sale con código 3. */
export class NotImplementedError extends UserError {
  constructor(commandName: string) {
    super(`El comando "${commandName}" todavía no está implementado.`, {
      exitCode: ExitCode.NotImplemented,
    });
    this.name = 'NotImplementedError';
  }
}

export function isUserError(error: unknown): error is UserError {
  return error instanceof UserError;
}
