import type { APIGatewayProxyEvent } from 'aws-lambda';

/**
 * Crea un evento de API Gateway de mentira para las pruebas.
 * Pasa solo los campos que te interesan; el resto lleva valores neutros.
 *
 * @example
 * const res = await handler(createApiEvent({ body: JSON.stringify({ id: 1 }) }));
 */
export function createApiEvent(overrides: Partial<APIGatewayProxyEvent> = {}): APIGatewayProxyEvent {
  const base = {
    body: null,
    headers: {},
    multiValueHeaders: {},
    httpMethod: 'GET',
    isBase64Encoded: false,
    path: '/',
    pathParameters: null,
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    stageVariables: null,
    resource: '/',
    // El contexto real tiene decenas de campos; en pruebas casi nunca se usan.
    requestContext: {} as APIGatewayProxyEvent['requestContext'],
  } satisfies APIGatewayProxyEvent;
  return { ...base, ...overrides };
}
