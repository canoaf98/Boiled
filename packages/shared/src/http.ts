import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';

/** Cabeceras que llevan todas las respuestas JSON. */
const JSON_HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
};

/**
 * Construye una respuesta de API Gateway con el cuerpo en JSON.
 *
 * @example
 * return jsonResponse(200, { ok: true });
 */
export function jsonResponse(
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {},
): APIGatewayProxyResult {
  return {
    statusCode,
    headers: { ...JSON_HEADERS, ...headers },
    body: JSON.stringify(body ?? null),
  };
}

/** Respuesta de error con una forma única: `{ error: { message, details? } }`. */
export function errorResponse(
  statusCode: number,
  message: string,
  details?: unknown,
): APIGatewayProxyResult {
  const error = details === undefined ? { message } : { message, details };
  return jsonResponse(statusCode, { error });
}

/**
 * Error con código HTTP. Lánzalo desde un handler envuelto con
 * `withErrorHandling` y se convertirá en la respuesta adecuada.
 */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

/**
 * Lee el cuerpo de un evento como JSON.
 * - Sin cuerpo devuelve `undefined`.
 * - Si el cuerpo no es JSON válido lanza `HttpError` 400.
 * - Entiende cuerpos codificados en base64 (`isBase64Encoded`).
 */
export function parseJsonBody<T = unknown>(
  event: Pick<APIGatewayProxyEvent, 'body'> & { isBase64Encoded?: boolean },
): T | undefined {
  if (event.body === null || event.body === undefined || event.body === '') {
    return undefined;
  }
  const text = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, 'El cuerpo de la petición no es JSON válido.');
  }
}
