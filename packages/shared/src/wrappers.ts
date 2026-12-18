import type { APIGatewayProxyResult } from 'aws-lambda';
import { errorResponse, HttpError } from './http.ts';

/** Cualquier handler asíncrono: recibe argumentos y devuelve una promesa. */
export type AsyncHandler<Args extends unknown[], Result> = (...args: Args) => Promise<Result>;

/** Destino de los registros. Por defecto es `console`. */
export interface Logger {
  info(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

export interface WithLoggingOptions {
  /** Nombre que aparece en cada línea de registro. */
  name?: string;
  logger?: Logger;
}

/**
 * Envuelve un handler para registrar inicio, fin, duración y errores.
 * No cambia ni los argumentos ni el resultado: el error se vuelve a lanzar.
 *
 * @example
 * export const handler = withLogging(async (event) => jsonResponse(200, {}));
 */
export function withLogging<Args extends unknown[], Result>(
  handler: AsyncHandler<Args, Result>,
  options: WithLoggingOptions = {},
): AsyncHandler<Args, Result> {
  const logger = options.logger ?? console;
  const name = options.name ?? (handler.name || 'handler');

  return async (...args: Args): Promise<Result> => {
    const startedAt = Date.now();
    logger.info(`[${name}] inicio`);
    try {
      const result = await handler(...args);
      logger.info(`[${name}] fin`, { durationMs: Date.now() - startedAt });
      return result;
    } catch (error) {
      logger.error(`[${name}] error`, {
        durationMs: Date.now() - startedAt,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };
}

/**
 * Convierte los errores de un handler HTTP en respuestas JSON:
 * `HttpError` conserva su código; cualquier otro error responde 500
 * sin filtrar detalles internos al cliente.
 */
export function withErrorHandling<Args extends unknown[]>(
  handler: AsyncHandler<Args, APIGatewayProxyResult>,
): AsyncHandler<Args, APIGatewayProxyResult> {
  return async (...args: Args): Promise<APIGatewayProxyResult> => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof HttpError) {
        return errorResponse(error.statusCode, error.message, error.details);
      }
      return errorResponse(500, 'Error interno del servidor.');
    }
  };
}
