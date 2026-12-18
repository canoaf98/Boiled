import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { HttpError, jsonResponse, withErrorHandling } from '@boiled/shared';

/** Método HTTP que atiende esta lambda. */
const METHOD = 'GET';

/**
 * Lambda "order-list".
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

    // TODO: lee del evento lo que necesites (event.pathParameters, event.headers…).
    const query = event.queryStringParameters ?? {};

    // TODO: escribe aquí la lógica de la lambda y devuelve su resultado.
    const result = { lambda: 'order-list', query };

    return jsonResponse(200, result);
  },
);
