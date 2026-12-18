import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { HttpError, jsonResponse, parseJsonBody, withErrorHandling } from '@boiled/shared';

/** Método HTTP que atiende esta lambda. */
const METHOD = 'POST';

/** Cuerpo JSON de la petición. TODO: cambia este tipo por los campos reales. */
type Input = Record<string, unknown>;

/**
 * Lambda "user-create".
 * TODO: describe en una frase qué hace.
 *
 * withErrorHandling convierte cada HttpError en su respuesta JSON
 * y cualquier otro error en un 500.
 */
export const handler = withErrorHandling(
  async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
    if (event.httpMethod !== METHOD) {
      throw new HttpError(405, `Método no permitido: ${event.httpMethod}.`);
    }

    // parseJsonBody lanza un HttpError 400 si el cuerpo no es JSON válido.
    const input = parseJsonBody<Input>(event);
    if (input === undefined) {
      throw new HttpError(400, 'Falta el cuerpo de la petición.');
    }

    // TODO: valida los campos de input antes de usarlos.

    // TODO: escribe aquí la lógica de la lambda y devuelve su resultado.
    const result = { lambda: 'user-create', input };

    return jsonResponse(201, result);
  },
);
