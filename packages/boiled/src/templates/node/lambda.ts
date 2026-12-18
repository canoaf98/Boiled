// Plantilla de `boiled new lambda`: un boceto de lambda HTTP listo para
// rellenar a mano. El package.json y el tsconfig.json salen de la plantilla
// canónica de core, para que todas las lambdas del monorepo tengan la misma forma.
import { type BoiledConfig, lambdaTemplate, type TemplateFile, type Versions } from '../../core/index.ts';

/** Métodos HTTP que entiende `--method`. */
export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

/** Métodos cuya petición lleva cuerpo JSON. */
const BODY_METHODS: readonly HttpMethod[] = ['POST', 'PUT', 'PATCH'];

export function isHttpMethod(value: string): value is HttpMethod {
  return (HTTP_METHODS as readonly string[]).includes(value);
}

export interface NodeLambdaOptions {
  /** Método HTTP que atiende la lambda. Por defecto `GET`. */
  method?: HttpMethod;
  /** Directorio de lambdas (relativo a la raíz). Por defecto, el de la configuración. */
  dir?: string;
  /** Versiones del package.json raíz (`readRootVersions`). */
  versions?: Versions;
}

function handlerWithoutBody(config: BoiledConfig, name: string, method: HttpMethod): string {
  return `import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { HttpError, jsonResponse, withErrorHandling } from '${config.scope}/shared';

/** Método HTTP que atiende esta lambda. */
const METHOD = '${method}';

/**
 * Lambda "${name}".
 * TODO: describe en una frase qué hace.
 *
 * withErrorHandling convierte cada HttpError en su respuesta JSON
 * y cualquier otro error en un 500.
 */
export const ${config.handlerExport} = withErrorHandling(
  async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
    if (event.httpMethod !== METHOD) {
      throw new HttpError(405, \`Método no permitido: \${event.httpMethod}.\`);
    }

    // TODO: lee del evento lo que necesites (event.pathParameters, event.headers…).
    const query = event.queryStringParameters ?? {};

    // TODO: escribe aquí la lógica de la lambda y devuelve su resultado.
    const result = { lambda: '${name}', query };

    return jsonResponse(200, result);
  },
);
`;
}

function handlerWithBody(config: BoiledConfig, name: string, method: HttpMethod): string {
  const status = method === 'POST' ? 201 : 200;
  return `import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { HttpError, jsonResponse, parseJsonBody, withErrorHandling } from '${config.scope}/shared';

/** Método HTTP que atiende esta lambda. */
const METHOD = '${method}';

/** Cuerpo JSON de la petición. TODO: cambia este tipo por los campos reales. */
type Input = Record<string, unknown>;

/**
 * Lambda "${name}".
 * TODO: describe en una frase qué hace.
 *
 * withErrorHandling convierte cada HttpError en su respuesta JSON
 * y cualquier otro error en un 500.
 */
export const ${config.handlerExport} = withErrorHandling(
  async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
    if (event.httpMethod !== METHOD) {
      throw new HttpError(405, \`Método no permitido: \${event.httpMethod}.\`);
    }

    // parseJsonBody lanza un HttpError 400 si el cuerpo no es JSON válido.
    const input = parseJsonBody<Input>(event);
    if (input === undefined) {
      throw new HttpError(400, 'Falta el cuerpo de la petición.');
    }

    // TODO: valida los campos de input antes de usarlos.

    // TODO: escribe aquí la lógica de la lambda y devuelve su resultado.
    const result = { lambda: '${name}', input };

    return jsonResponse(${status}, result);
  },
);
`;
}

function testWithoutBody(config: BoiledConfig, name: string, method: HttpMethod): string {
  const handler = config.handlerExport;
  const other = method === 'GET' ? 'POST' : 'GET';
  return `import { describe, expect, it } from 'vitest';
import { createApiEvent } from '${config.scope}/shared';
import { ${handler} } from './${config.handlerFile}';

describe('${name}', () => {
  it('responde 200 con el resultado', async () => {
    const event = createApiEvent({ httpMethod: '${method}', queryStringParameters: { id: '1' } });

    const res = await ${handler}(event);

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', query: { id: '1' } });
  });

  it('responde 405 si el método no es ${method}', async () => {
    const res = await ${handler}(createApiEvent({ httpMethod: '${other}' }));

    expect(res.statusCode).toBe(405);
    expect(JSON.parse(res.body).error.message).toContain('Método no permitido');
  });

  // TODO: añade una prueba por cada caso de tu lógica.
});
`;
}

function testWithBody(config: BoiledConfig, name: string, method: HttpMethod): string {
  const handler = config.handlerExport;
  const status = method === 'POST' ? 201 : 200;
  return `import { describe, expect, it } from 'vitest';
import { createApiEvent } from '${config.scope}/shared';
import { ${handler} } from './${config.handlerFile}';

describe('${name}', () => {
  it('responde ${status} con el resultado', async () => {
    const event = createApiEvent({ httpMethod: '${method}', body: JSON.stringify({ id: 1 }) });

    const res = await ${handler}(event);

    expect(res.statusCode).toBe(${status});
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', input: { id: 1 } });
  });

  it('responde 400 si falta el cuerpo o no es JSON válido', async () => {
    const empty = await ${handler}(createApiEvent({ httpMethod: '${method}' }));
    const broken = await ${handler}(createApiEvent({ httpMethod: '${method}', body: '{no es json' }));

    expect(empty.statusCode).toBe(400);
    expect(broken.statusCode).toBe(400);
  });

  it('responde 405 si el método no es ${method}', async () => {
    const res = await ${handler}(createApiEvent({ httpMethod: 'GET' }));

    expect(res.statusCode).toBe(405);
    expect(JSON.parse(res.body).error.message).toContain('Método no permitido');
  });

  // TODO: añade una prueba por cada caso de tu lógica.
});
`;
}

/**
 * Archivos de una lambda HTTP nueva: handler tipado con TODOs, pruebas que
 * pasan tal cual (caso feliz + errores), package.json y tsconfig.json.
 * `name` debe venir ya validado (kebab-case).
 */
export function nodeLambdaTemplate(
  config: BoiledConfig,
  name: string,
  options: NodeLambdaOptions = {},
): TemplateFile[] {
  const method = options.method ?? 'GET';
  const effective: BoiledConfig = { ...config, lambdasDir: options.dir ?? config.lambdasDir };
  const dir = `${effective.lambdasDir}/${name}`;
  const withBody = BODY_METHODS.includes(method);

  const handler = withBody ? handlerWithBody(config, name, method) : handlerWithoutBody(config, name, method);
  const test = withBody ? testWithBody(config, name, method) : testWithoutBody(config, name, method);

  // De core se aprovechan package.json y tsconfig.json; handler y pruebas son los de arriba.
  const handlerPath = `${dir}/${config.handlerFile}`;
  const testPath = `${dir}/${config.testFile}`;
  const rest = lambdaTemplate(effective, name, options.versions).filter(
    (file) => file.path !== handlerPath && file.path !== testPath,
  );

  return [{ path: handlerPath, content: handler }, { path: testPath, content: test }, ...rest];
}
