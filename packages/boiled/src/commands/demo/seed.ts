// `boiled demo seed`: genera un monorepo de práctica con muchas lambdas variadas
// (y algunas webs) para ensayar búsquedas y cambios en masa sin riesgo.
import { randomBytes } from 'node:crypto';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type BoiledConfig,
  type ChangePlan,
  componentTemplate,
  CONFIG_FILE,
  defineCommand,
  dirExists,
  fileExists,
  lambdaTemplate,
  parseProps,
  plural,
  readRootVersions,
  resolveConfig,
  ROOT_MARKER,
  type TemplateFile,
  toPosix,
  UsageError,
  UserError,
  type Versions,
  webTemplate,
  workspaceAt,
} from '../../core/index.ts';

// ---------------------------------------------------------------------------
// Nombres
// ---------------------------------------------------------------------------

const DOMAINS = [
  'user', 'order', 'invoice', 'product', 'payment', 'cart', 'session', 'report', 'shipment', 'customer',
  'ticket', 'coupon', 'review', 'account', 'notification', 'inventory', 'subscription', 'category', 'address', 'refund',
] as const;

const ACTIONS = ['create', 'get', 'list', 'update', 'delete', 'search', 'export', 'import', 'archive', 'validate'] as const;

const WEB_NAMES = ['admin', 'store', 'portal', 'dashboard', 'backoffice', 'landing'] as const;

/** Componentes de ejemplo: nombre y props (formato de `--props`). */
const COMPONENTS: readonly { name: string; props: string }[] = [
  { name: 'Button', props: 'label:string,onClick?:() => void' },
  { name: 'UserCard', props: 'name:string,email?:string' },
  { name: 'Header', props: 'title:string' },
  { name: 'Badge', props: 'text:string,count?:number' },
  { name: 'Footer', props: '' },
  { name: 'PriceTag', props: 'amount:number,currency?:string' },
];

const COMPONENTS_PER_WEB = 4;

/** Límites para que un despiste (`--count 1000000`) no llene el disco. */
export const MAX_LAMBDAS = 5000;
export const MAX_WEBS = 50;

/**
 * Nombre de la lambda número `index` (desde 0): `user-create`, `user-get`…
 * Hay 200 combinaciones; a partir de ahí se repiten con sufijo `-v2`, `-v3`…
 */
export function demoLambdaName(index: number): string {
  const action = ACTIONS[index % ACTIONS.length] ?? 'create';
  const domain = DOMAINS[Math.floor(index / ACTIONS.length) % DOMAINS.length] ?? 'user';
  const round = Math.floor(index / (ACTIONS.length * DOMAINS.length));
  return round === 0 ? `${domain}-${action}` : `${domain}-${action}-v${round + 1}`;
}

/** Nombre de la web número `index` (desde 0): `admin`, `store`… y luego `web-07`, `web-08`… */
export function demoWebName(index: number): string {
  return WEB_NAMES[index] ?? `web-${String(index + 1).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Plantillas de lambdas: seis estilos distintos de handler
// ---------------------------------------------------------------------------

/** Estilos de handler que se van alternando. Exportado para las pruebas. */
export const HANDLER_STYLES = ['arrow', 'function', 'typed', 'body', 'helper', 'wrapped'] as const;
export type HandlerStyle = (typeof HANDLER_STYLES)[number];

export function demoHandlerStyle(index: number): HandlerStyle {
  return HANDLER_STYLES[index % HANDLER_STYLES.length] ?? 'arrow';
}

interface LambdaSource {
  handler: string;
  test: string;
}

const AWS_TYPES = `import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';`;

function lambdaSource(config: BoiledConfig, name: string, style: HandlerStyle): LambdaSource {
  const h = config.handlerExport;
  const shared = `${config.scope}/shared`;
  const testHeader = `import { describe, expect, it } from 'vitest';
import { createApiEvent } from '${shared}';
import { ${h} } from './${config.handlerFile}';
`;

  switch (style) {
    case 'arrow':
      return {
        handler: `${AWS_TYPES}
import { jsonResponse } from '${shared}';

// Lambda "${name}": constante con función flecha.
export const ${h} = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  return jsonResponse(200, { lambda: '${name}', path: event.path });
};
`,
        test: `${testHeader}
describe('${name}', () => {
  it('responde 200', async () => {
    const res = await ${h}(createApiEvent({ path: '/${name}' }));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', path: '/${name}' });
  });
});
`,
      };

    case 'function':
      return {
        handler: `${AWS_TYPES}
import { jsonResponse } from '${shared}';

// Lambda "${name}": declaración de función clásica.
export async function ${h}(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const id = event.pathParameters?.id ?? 'sin-id';
  return jsonResponse(200, { lambda: '${name}', id });
}
`,
        test: `${testHeader}
describe('${name}', () => {
  it('devuelve el id de la ruta', async () => {
    const res = await ${h}(createApiEvent({ pathParameters: { id: '42' } }));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', id: '42' });
  });

  it('usa "sin-id" si la ruta no trae id', async () => {
    const res = await ${h}(createApiEvent());

    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', id: 'sin-id' });
  });
});
`,
      };

    case 'typed':
      return {
        handler: `${AWS_TYPES}
import { jsonResponse } from '${shared}';

type Handler = (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult>;

// Lambda "${name}": constante con el tipo anotado.
export const ${h}: Handler = async (event) => {
  const limit = Number(event.queryStringParameters?.limit ?? 10);
  return jsonResponse(200, { lambda: '${name}', limit });
};
`,
        test: `${testHeader}
describe('${name}', () => {
  it('lee el límite de la query', async () => {
    const res = await ${h}(createApiEvent({ queryStringParameters: { limit: '25' } }));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', limit: 25 });
  });

  it('usa 10 como límite por defecto', async () => {
    const res = await ${h}(createApiEvent());

    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', limit: 10 });
  });
});
`,
      };

    case 'body':
      return {
        handler: `${AWS_TYPES}
import { errorResponse, jsonResponse, parseJsonBody } from '${shared}';

interface Input {
  name: string;
}

function buildMessage(name: string): string {
  return \`Hola, \${name}\`;
}

// Lambda "${name}": lee y valida el cuerpo JSON.
export const ${h} = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const input = parseJsonBody<Input>(event);
  if (input === undefined || typeof input.name !== 'string') {
    return errorResponse(400, 'Falta el campo "name".');
  }
  return jsonResponse(201, { lambda: '${name}', message: buildMessage(input.name) });
};
`,
        test: `${testHeader}
describe('${name}', () => {
  it('responde 201 con un saludo', async () => {
    const res = await ${h}(createApiEvent({ httpMethod: 'POST', body: JSON.stringify({ name: 'Ana' }) }));

    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', message: 'Hola, Ana' });
  });

  it('responde 400 si falta el cuerpo', async () => {
    const res = await ${h}(createApiEvent({ httpMethod: 'POST' }));

    expect(res.statusCode).toBe(400);
  });
});
`,
      };

    case 'helper':
      return {
        handler: `import { randomUUID } from 'node:crypto';
${AWS_TYPES}
import { jsonResponse } from '${shared}';

// TODO: sustituir por el identificador real de la base de datos.
function createId(): string {
  return randomUUID();
}

// Lambda "${name}": función con un import de Node y un helper local.
export async function ${h}(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  console.log('${name}: petición recibida', event.httpMethod);
  return jsonResponse(200, { lambda: '${name}', id: createId(), method: event.httpMethod });
}
`,
        test: `${testHeader}
describe('${name}', () => {
  it('responde 200 con un id nuevo', async () => {
    const res = await ${h}(createApiEvent({ httpMethod: 'PUT' }));
    const body = JSON.parse(res.body) as { lambda: string; id: string; method: string };

    expect(res.statusCode).toBe(200);
    expect(body.lambda).toBe('${name}');
    expect(body.method).toBe('PUT');
    expect(body.id).not.toBe('');
  });
});
`,
      };

    case 'wrapped':
      return {
        handler: `${AWS_TYPES}
import { jsonResponse, withLogging } from '${shared}';

// Lambda "${name}": el handler ya viene envuelto con withLogging.
export const ${h} = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  return jsonResponse(200, { lambda: '${name}', resource: event.resource });
});
`,
        test: `${testHeader}
describe('${name}', () => {
  it('responde 200', async () => {
    const res = await ${h}(createApiEvent({ resource: '/${name}' }));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', resource: '/${name}' });
  });
});
`,
      };
  }
}

/**
 * Archivos de una lambda de demostración. `package.json` y `tsconfig.json`
 * salen de la plantilla canónica de core; handler y pruebas son propios.
 */
export function demoLambdaFiles(
  config: BoiledConfig,
  name: string,
  style: HandlerStyle,
  versions: Versions,
): TemplateFile[] {
  const dir = `${config.lambdasDir}/${name}`;
  const handlerPath = `${dir}/${config.handlerFile}`;
  const testPath = `${dir}/${config.testFile}`;
  const source = lambdaSource(config, name, style);
  const rest = lambdaTemplate(config, name, versions).filter(
    (file) => file.path !== handlerPath && file.path !== testPath,
  );
  return [{ path: handlerPath, content: source.handler }, { path: testPath, content: source.test }, ...rest];
}

/** Archivos de una web de demostración con cuatro componentes (van rotando). */
export function demoWebFiles(config: BoiledConfig, index: number, versions: Versions): TemplateFile[] {
  const name = demoWebName(index);
  const components = Array.from({ length: COMPONENTS_PER_WEB }, (_, offset) => COMPONENTS[(index + offset) % COMPONENTS.length]);
  const names = components.flatMap((component) => (component === undefined ? [] : [component.name]));
  // El barril de la web ya nace reexportando sus componentes.
  const files = [...webTemplate(config, name, versions, names)];
  for (const component of components) {
    if (component === undefined) continue;
    files.push(
      ...componentTemplate(config, `${config.websDir}/${name}`, component.name, parseProps(component.props)),
    );
  }
  return files;
}

// ---------------------------------------------------------------------------
// Plantilla de la raíz (solo cuando el monorepo es nuevo)
// ---------------------------------------------------------------------------

/** Versiones del monorepo de demostración: las mismas que usa Boiled. */
const DEMO_VERSIONS: Versions = {
  '@testing-library/dom': '^10.4.2',
  '@testing-library/jest-dom': '^8.0.0',
  '@testing-library/react': '^16.3.3',
  '@types/aws-lambda': '^8.10.165',
  '@types/node': '^24.0.0',
  '@types/react': '^19.3.4',
  '@types/react-dom': '^19.3.0',
  '@vitejs/plugin-react': '^6.3.1',
  jsdom: '^31.3.0',
  lerna: '^10.1.3',
  react: '^19.3.1',
  'react-dom': '^19.3.1',
  typescript: '^7.1.2',
  vite: '^8.4.4',
  vitest: '^5.1.2',
};

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// Mismos nombres y mismo comportamiento que el `@boiled/shared` real, para que
// lo que genera `boiled new lambda` compile también dentro del demo.
const SHARED_SOURCE = `// Helpers para las lambdas de demostración (versión reducida de @boiled/shared).
import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';

/** Respuesta de API Gateway con el cuerpo en JSON. */
export function jsonResponse(
  statusCode: number,
  body: unknown,
  headers: Record<string, string> = {},
): APIGatewayProxyResult {
  return {
    statusCode,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    body: JSON.stringify(body ?? null),
  };
}

/** Respuesta de error con una forma única: \`{ error: { message, details? } }\`. */
export function errorResponse(statusCode: number, message: string, details?: unknown): APIGatewayProxyResult {
  return jsonResponse(statusCode, { error: details === undefined ? { message } : { message, details } });
}

/** Error con código HTTP: lánzalo dentro de un handler envuelto con \`withErrorHandling\`. */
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

/** Lee el cuerpo de un evento como JSON. Sin cuerpo devuelve \`undefined\`; si no es JSON lanza \`HttpError\` 400. */
export function parseJsonBody<T = unknown>(event: Pick<APIGatewayProxyEvent, 'body'>): T | undefined {
  if (event.body === null || event.body === undefined || event.body === '') return undefined;
  try {
    return JSON.parse(event.body) as T;
  } catch {
    throw new HttpError(400, 'El cuerpo de la petición no es JSON válido.');
  }
}

/** Convierte los errores de un handler en respuestas JSON: \`HttpError\` conserva su código; el resto es un 500. */
export function withErrorHandling<Args extends unknown[]>(
  handler: (...args: Args) => Promise<APIGatewayProxyResult>,
): (...args: Args) => Promise<APIGatewayProxyResult> {
  return async (...args: Args): Promise<APIGatewayProxyResult> => {
    try {
      return await handler(...args);
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error.statusCode, error.message, error.details);
      return errorResponse(500, 'Error interno del servidor.');
    }
  };
}

/** Envuelve un handler para registrar su inicio y su fin. */
export function withLogging<Args extends unknown[], Result>(
  handler: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return async (...args: Args): Promise<Result> => {
    console.info('[handler] inicio');
    const result = await handler(...args);
    console.info('[handler] fin');
    return result;
  };
}

/** Evento de API Gateway de mentira para las pruebas. */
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
    requestContext: {} as APIGatewayProxyEvent['requestContext'],
  } satisfies APIGatewayProxyEvent;
  return { ...base, ...overrides };
}
`;

function vitestConfig(config: BoiledConfig): string {
  const areas = [config.packagesDir, config.lambdasDir, config.websDir].map((area) => `'${area}'`).join(', ');
  return `import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const fromRoot = (relPath: string): string => fileURLToPath(new URL(relPath, import.meta.url));

// Carpetas del monorepo que contienen pruebas.
const AREAS = [${areas}];

export default defineConfig({
  resolve: {
    // El paquete compartido se resuelve a su código fuente: no hace falta compilarlo.
    alias: { '${config.scope}/shared': fromRoot('./${config.packagesDir}/shared/src/index.ts') },
  },
  test: {
    passWithNoTests: true,
    projects: [
      {
        // Pruebas de Node: lambdas y paquetes (*.test.ts).
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: AREAS.map((area) => \`\${area}/**/*.test.ts\`),
          exclude: ['**/node_modules/**', '**/dist/**'],
        },
      },
      {
        // Pruebas de React: componentes y webs (*.test.tsx) en un DOM simulado.
        extends: true,
        plugins: [react()],
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: AREAS.map((area) => \`\${area}/**/*.test.tsx\`),
          exclude: ['**/node_modules/**', '**/dist/**'],
          setupFiles: [fromRoot('./vitest.setup.ts')],
        },
      },
    ],
  },
});
`;
}

const VITEST_SETUP = `// Añade a \`expect\` los matchers de DOM y desmonta lo renderizado tras cada prueba.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});
`;

function readme(lambdas: number, webs: number): string {
  return `# Monorepo de demostración de Boiled

Generado con \`boiled demo seed\`: ${plural(lambdas, 'lambda')} y ${plural(webs, 'web', 'webs')} para practicar
búsquedas y cambios en masa sin riesgo. Si algo sale mal, borra la carpeta y genera otra.

Desde el repositorio de Boiled, apunta a esta carpeta con \`--root\`:

\`\`\`
yarn boiled list lambdas --root <esta carpeta>
yarn boiled find text "console\\.log" --root <esta carpeta>
yarn boiled find function buildMessage --root <esta carpeta>
yarn boiled mod rename-function --from buildMessage --to buildGreeting --root <esta carpeta>
yarn boiled mod wrap-handler --with withLogging --from @boiled/shared --root <esta carpeta> --filter "user-*"
\`\`\`

Todos los comandos \`mod\` simulan por defecto; añade \`--write\` para aplicar.

Las lambdas alternan seis estilos de handler (flecha, función, tipo anotado, con cuerpo JSON,
con helper local y ya envuelto con \`withLogging\`), así los codemods encuentran casos distintos.

Para ejecutar las pruebas de lo generado: \`yarn install\` y después \`yarn test\`.
`;
}

/** Archivos de la raíz de un monorepo nuevo: configuración y el paquete `shared`. */
export function demoRootFiles(config: BoiledConfig, lambdas: number, webs: number): TemplateFile[] {
  const { lambdasDir, websDir, packagesDir, scope } = config;
  const sharedDir = `${packagesDir}/shared`;
  return [
    { path: ROOT_MARKER, content: json({ version: '0.0.0', npmClient: 'yarn' }) },
    {
      path: 'package.json',
      content: json({
        name: 'boiled-demo',
        version: '0.0.0',
        private: true,
        type: 'module',
        workspaces: [`${packagesDir}/*`, `${lambdasDir}/*`, `${websDir}/*`],
        scripts: { test: 'vitest run', typecheck: 'tsc -p tsconfig.json --noEmit', lerna: 'lerna' },
        devDependencies: DEMO_VERSIONS,
      }),
    },
    { path: CONFIG_FILE, content: json(config) },
    {
      path: 'tsconfig.base.json',
      content: json({
        compilerOptions: {
          target: 'ES2023',
          lib: ['ES2023', 'DOM', 'DOM.Iterable'],
          module: 'ESNext',
          moduleResolution: 'bundler',
          jsx: 'react-jsx',
          types: ['node'],
          strict: true,
          verbatimModuleSyntax: true,
          allowImportingTsExtensions: true,
          isolatedModules: true,
          skipLibCheck: true,
          noEmit: true,
          paths: { [`${scope}/shared`]: [`./${sharedDir}/src/index.ts`] },
        },
      }),
    },
    {
      path: 'tsconfig.json',
      content: json({
        extends: './tsconfig.base.json',
        include: [`${packagesDir}/*/src`, lambdasDir, websDir, 'vitest.config.ts', 'vitest.setup.ts'],
        exclude: ['**/node_modules', '**/dist'],
      }),
    },
    { path: 'vitest.config.ts', content: vitestConfig(config) },
    { path: 'vitest.setup.ts', content: VITEST_SETUP },
    { path: '.gitignore', content: 'node_modules/\ndist/\ncoverage/\n*.log\n' },
    { path: 'README.md', content: readme(lambdas, webs) },
    {
      path: `${sharedDir}/package.json`,
      content: json({
        name: `${scope}/shared`,
        version: '0.0.0',
        private: true,
        type: 'module',
        main: 'src/index.ts',
        types: 'src/index.ts',
        devDependencies: { '@types/aws-lambda': DEMO_VERSIONS['@types/aws-lambda'] },
      }),
    },
    { path: `${sharedDir}/src/index.ts`, content: SHARED_SOURCE },
  ];
}

// ---------------------------------------------------------------------------
// El comando
// ---------------------------------------------------------------------------

function isDirEmpty(dir: string): boolean {
  return readdirSync(dir).length === 0;
}

function isExistingFile(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

/** Carpeta nueva dentro del directorio temporal del sistema (todavía sin crear). */
function newTempDir(): string {
  // realpath evita las rutas cortas de Windows (RUNNER~1) y los enlaces de macOS.
  const tmp = realpathSync.native(os.tmpdir());
  return path.join(tmp, `boiled-demo-${randomBytes(4).toString('hex')}`);
}

function checkRange(value: number, option: string, max: number): number {
  if (value < 0 || value > max) {
    throw new UsageError(`--${option} debe estar entre 0 y ${max} (valor: ${value}).`);
  }
  return value;
}

/** Registra los archivos en el plan. Si el archivo principal ya existe distinto, omite la unidad entera. */
function planUnit(plan: ChangePlan, files: readonly TemplateFile[]): void {
  const [main] = files;
  if (main === undefined) return;
  const existing = plan.read(main.path);
  const taken = existing !== undefined && plan.create(main.path, main.content, { ifExists: 'skip' }) === 'skip';
  if (taken) return;
  for (const file of files) plan.create(file.path, file.content, { ifExists: 'skip' });
}

export const commands = [
  defineCommand({
    name: 'demo seed',
    summary: 'Genera muchas lambdas de ejemplo para practicar cambios en masa.',
    usage: 'demo seed [--count <n>] [--webs <m>] [--dir <dir>]',
    description:
      'Crea un monorepo de demostración con <n> lambdas (seis estilos de handler que se alternan) y <m> webs con componentes. ' +
      'Sin --dir se genera en una carpeta nueva del directorio temporal del sistema y se imprime su ruta. ' +
      'Si el destino (--dir o --root) ya es un monorepo, solo se le añaden las lambdas que falten (y webs si pasas --webs); las que ya existen se omiten. ' +
      'Con tantos archivos conviene añadir --summary para ver solo la lista.',
    options: {
      count: { type: 'string', description: 'Cuántas lambdas generar.', valueName: 'n', default: '150' },
      webs: {
        type: 'string',
        description: 'Cuántas webs generar (por defecto 2 en un monorepo nuevo y 0 en uno existente).',
        valueName: 'm',
      },
      dir: { type: 'string', description: 'Directorio donde crear un monorepo de demostración nuevo.', valueName: 'dir' },
    },
    examples: [
      'demo seed --count 150 --summary',
      'demo seed --count 150 --write',
      'demo seed --count 20 --webs 1 --dir ../boiled-demo --write',
    ],
    writes: true,
    run(ctx) {
      // 1) Validar antes de tocar nada.
      const count = checkRange(ctx.args.integer('count') ?? 150, 'count', MAX_LAMBDAS);
      const websOption = ctx.args.integer('webs');
      if (websOption !== undefined) checkRange(websOption, 'webs', MAX_WEBS);
      if (ctx.common.filter.length > 0) {
        ctx.out.warn('Aviso: demo seed no usa --filter; se generan todas las lambdas pedidas.');
      }

      // 2) Decidir el destino: --dir, si no --root, y si no una carpeta temporal nueva.
      const explicit = ctx.args.string('dir') ?? ctx.common.root;
      if (explicit !== undefined && explicit.trim() === '') {
        throw new UsageError('--dir no puede estar vacío.');
      }
      const root = explicit === undefined ? newTempDir() : path.resolve(ctx.cwd, explicit);
      if (isExistingFile(root)) {
        throw new UserError(`El destino "${toPosix(root)}" es un archivo, no un directorio.`);
      }
      const existing = fileExists(path.join(root, ROOT_MARKER));
      if (!existing && dirExists(root) && !isDirEmpty(root)) {
        throw new UserError(`El directorio "${toPosix(root)}" no está vacío y no es un monorepo (no tiene ${ROOT_MARKER}).`, {
          hint: 'Elige un directorio vacío o que no exista, o la raíz de un monorepo.',
        });
      }

      // 3) Planificar. En un monorepo existente no se toca la raíz: solo se añaden unidades.
      const config = existing ? workspaceAt(root).config : resolveConfig({});
      const versions = existing ? readRootVersions(root) : DEMO_VERSIONS;
      const webs = websOption ?? (existing ? 0 : 2);
      const plan = ctx.plan(root);

      if (!existing) {
        for (const file of demoRootFiles(config, count, webs)) plan.create(file.path, file.content);
      }
      for (let index = 0; index < count; index += 1) {
        planUnit(plan, demoLambdaFiles(config, demoLambdaName(index), demoHandlerStyle(index), versions));
      }
      for (let index = 0; index < webs; index += 1) {
        planUnit(plan, demoWebFiles(config, index, versions));
      }

      const where = toPosix(root);
      ctx.out.print(
        existing
          ? `Destino: ${where} (monorepo existente: se añaden ${plural(count, 'lambda')} y ${plural(webs, 'web', 'webs')})`
          : `Destino: ${where} (monorepo nuevo con ${plural(count, 'lambda')} y ${plural(webs, 'web', 'webs')})`,
      );
      ctx.out.print();

      // 4) Con --json la ruta del destino va en el resultado (si no, nadie
      //    sabría dónde está la carpeta temporal).
      const empty = plan.isEmpty();
      const code = ctx.finish(plan, {
        extra: { root: where, mode: existing ? 'existing' : 'new', lambdas: count, webs },
      });
      if (ctx.common.write && !empty) {
        ctx.out.print();
        ctx.out.print('Para practicar, apunta los comandos a esa carpeta:');
        ctx.out.print(`  boiled list lambdas --root "${where}"`);
        ctx.out.print(`  boiled find text "console\\.log" --root "${where}"`);
      }
      return code;
    },
  }),
];
