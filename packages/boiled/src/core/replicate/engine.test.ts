// Pruebas del motor de réplicas sobre código realista y variado: los seis
// estilos de handler de `demo seed`, pruebas, componentes y JSON. Aquí no hay
// git ni disco: se aprende de (antes, después) y se aplica a textos.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { UserError } from '../errors.ts';
import { applyReplicaFile } from './apply.ts';
import { learnFile } from './learn.ts';
import { commentLine, isUntouchedScript, literal, quote, renderReplicaScript } from './render.ts';
import { applyImportStep, findScope, parseSource } from './structure.ts';
import type { FileOutcome, InsertStep, Replica, ReplicaFile, ReplicaStep } from './types.ts';
import { isReplicaLike, parseReplica } from './validate.ts';

const HEAD = `import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';\n`;

/** Los seis estilos de handler que alterna `demo seed`. */
const STYLES: Record<string, (name: string) => string> = {
  arrow: (name) => `${HEAD}import { jsonResponse } from '@boiled/shared';

// Lambda "${name}": constante con función flecha.
export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  return jsonResponse(200, { lambda: '${name}', path: event.path });
};
`,
  fn: (name) => `${HEAD}import { jsonResponse } from '@boiled/shared';

// Lambda "${name}": declaración de función clásica.
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const id = event.pathParameters?.id ?? 'sin-id';
  return jsonResponse(200, { lambda: '${name}', id });
}
`,
  typed: (name) => `${HEAD}import { jsonResponse } from '@boiled/shared';

type Handler = (event: APIGatewayProxyEvent) => Promise<APIGatewayProxyResult>;

// Lambda "${name}": constante con el tipo anotado.
export const handler: Handler = async (event) => {
  const limit = Number(event.queryStringParameters?.limit ?? 10);
  return jsonResponse(200, { lambda: '${name}', limit });
};
`,
  wrapped: (name) => `${HEAD}import { jsonResponse, withLogging } from '@boiled/shared';

// Lambda "${name}": el handler ya viene envuelto con withLogging.
export const handler = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  return jsonResponse(200, { lambda: '${name}', resource: event.resource });
});
`,
  body: (name) => `${HEAD}import { errorResponse, jsonResponse, parseJsonBody } from '@boiled/shared';

interface Input {
  name: string;
}

function buildMessage(name: string): string {
  return \`Hola, \${name}\`;
}

// Lambda "${name}": lee y valida el cuerpo JSON.
export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const input = parseJsonBody<Input>(event);
  if (input === undefined || typeof input.name !== 'string') {
    return errorResponse(400, 'Falta el campo "name".');
  }
  return jsonResponse(201, { lambda: '${name}', message: buildMessage(input.name) });
};
`,
  helper: (name) => `import { randomUUID } from 'node:crypto';
${HEAD}import { jsonResponse } from '@boiled/shared';

// TODO: sustituir por el identificador real de la base de datos.
function createId(): string {
  return randomUUID();
}

// Lambda "${name}": función con un import de Node y un helper local.
export async function handler(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  console.log('${name}: petición recibida', event.httpMethod);
  return jsonResponse(200, { lambda: '${name}', id: createId(), method: event.httpMethod });
}
`,
};
const style = (kind: string, name: string): string => (STYLES[kind] ?? (() => ''))(name);

const EXAMPLE = 'lambdas/user-create/index.ts';
const TARGETS = 'lambdas/{name}/index.ts';
const OTHERS: [kind: string, name: string][] = [
  ['arrow', 'order-export'],
  ['fn', 'order-get'],
  ['typed', 'order-archive'],
  ['wrapped', 'invoice-list'],
  ['body', 'product-validate'],
  ['helper', 'product-create'],
];

function learn(before: string | undefined, after: string, options: Partial<Parameters<typeof learnFile>[0]> = {}): ReplicaFile {
  return learnFile({ example: EXAMPLE, before, after, targets: TARGETS, name: 'user-create', ...options }).file;
}

function applyTo(file: ReplicaFile, text: string | undefined, name: string, relPath = `lambdas/${name}/index.ts`): FileOutcome {
  return applyReplicaFile(file, text, { relPath, name });
}

/** Aplica a los seis estilos y devuelve estado + texto por estilo. Comprueba además la segunda pasada. */
function applyToAll(file: ReplicaFile): Record<string, FileOutcome> {
  const result: Record<string, FileOutcome> = {};
  for (const [kind, name] of OTHERS) {
    const outcome = applyTo(file, style(kind, name), name);
    result[kind] = outcome;
    if (outcome.status === 'apply') {
      // Idempotencia: sobre el resultado, "ya aplicado" y ni un byte distinto.
      expect(applyTo(file, outcome.text, name).status, `segunda pasada en ${kind}`).toBe('done');
    }
  }
  return result;
}

const statuses = (result: Record<string, FileOutcome>): Record<string, string> =>
  Object.fromEntries(Object.entries(result).map(([kind, outcome]) => [kind, outcome.status]));

const steps = (file: ReplicaFile): ReplicaStep[] => file.steps ?? [];

describe('aprender y aplicar: imports y posiciones por estructura', () => {
  const before = style('arrow', 'user-create');
  const after = before
    .replace(`import type`, `import { randomUUID } from 'node:crypto';\nimport type`)
    .replace(`  return jsonResponse`, `  const requestId = randomUUID();\n  console.info('user-create: inicio', requestId, event.path);\n  return jsonResponse`);

  it('aprende un import y una inserción con las dos posiciones que cumple el ejemplo', () => {
    const file = learn(before, after);
    expect(file.indent).toBe('  ');
    expect(steps(file)).toEqual([
      { kind: 'import', module: 'node:crypto', named: ['randomUUID'] },
      {
        kind: 'insert',
        put: ['const requestId = randomUUID();', `console.info('{{name-kebab}}: inicio', requestId, event.path);`],
        in: 'handler',
        at: ['start', 'before-return'],
        needs: ['randomUUID', 'event'],
      },
    ]);
  });

  it('con posición ambigua solo toca los destinos donde ambas coinciden', () => {
    const result = applyToAll(learn(before, after));
    expect(statuses(result)).toEqual({ arrow: 'apply', fn: 'skip', typed: 'skip', wrapped: 'apply', body: 'skip', helper: 'skip' });
    expect(result['fn']?.reasons[0]).toContain('posición ambigua');
  });

  it('con una sola posición replica en los seis estilos, con el nombre de cada destino', () => {
    const file = learn(before, after);
    (steps(file)[1] as InsertStep).at = 'start';
    const result = applyToAll(file);
    expect(statuses(result)).toEqual({ arrow: 'apply', fn: 'apply', typed: 'apply', wrapped: 'apply', body: 'apply', helper: 'apply' });
    expect(result['wrapped']?.text).toBe(`${HEAD}import { jsonResponse, withLogging } from '@boiled/shared';
import { randomUUID } from 'node:crypto';

// Lambda "invoice-list": el handler ya viene envuelto con withLogging.
export const handler = withLogging(async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const requestId = randomUUID();
  console.info('invoice-list: inicio', requestId, event.path);
  return jsonResponse(200, { lambda: 'invoice-list', resource: event.resource });
});
`);
    // El estilo "helper" ya importaba randomUUID: no se duplica.
    expect(result['helper']?.text?.match(/randomUUID } from 'node:crypto'/g)).toHaveLength(1);
    expect(result['typed']?.text).toContain(`export const handler: Handler = async (event) => {\n  const requestId = randomUUID();`);
  });

  it('antes del return final: exige que existan los nombres que usan las líneas nuevas', () => {
    const fnBefore = style('fn', 'user-create');
    const fnAfter = fnBefore.replace(`  return jsonResponse`, `  if (id === 'sin-id') console.warn('user-create: sin id');\n  return jsonResponse`);
    const file = learn(fnBefore, fnAfter);
    expect(steps(file)).toEqual([
      { kind: 'insert', put: [`if (id === 'sin-id') console.warn('{{name-kebab}}: sin id');`], in: 'handler', at: 'before-return', needs: ['id'] },
    ]);
    const result = applyToAll(file);
    expect(statuses(result)).toEqual({ arrow: 'skip', fn: 'apply', typed: 'skip', wrapped: 'skip', body: 'skip', helper: 'skip' });
    expect(result['arrow']?.reasons).toEqual(['las líneas nuevas usan «id», que aquí no existe en ese punto de «handler»']);
    expect(result['fn']?.text).toContain(`  if (id === 'sin-id') console.warn('order-get: sin id');\n  return jsonResponse(200, { lambda: 'order-get', id });`);
  });

  it('constante tras los imports y export al final del archivo', () => {
    const edited = before.replace(`\n// Lambda`, `\nconst SERVICE = 'user-create';\n\n// Lambda`) + `\nexport const NAME = SERVICE;\n`;
    const file = learn(before, edited);
    expect(steps(file)).toEqual([
      { kind: 'insert', put: [`const SERVICE = '{{name-kebab}}';`], at: 'after-imports' },
      { kind: 'insert', put: ['', 'export const NAME = SERVICE;'], at: 'end', needs: ['SERVICE'] },
    ]);
    const result = applyToAll(file);
    expect(Object.values(statuses(result))).toEqual(['apply', 'apply', 'apply', 'apply', 'apply', 'apply']);
    expect(result['body']?.text).toContain(`from '@boiled/shared';\n\nconst SERVICE = 'product-validate';\n\ninterface Input {`);
    expect(result['body']?.text?.endsWith(`};\n\nexport const NAME = SERVICE;\n`)).toBe(true);
  });

  it('añade un nombre a un import que ya existe y no lo repite donde ya estaba', () => {
    const edited = before.replace(`{ jsonResponse }`, `{ errorResponse, jsonResponse }`);
    const file = learn(before, edited);
    expect(steps(file)).toEqual([{ kind: 'import', module: '@boiled/shared', named: ['errorResponse'] }]);
    const result = applyToAll(file);
    expect(statuses(result)).toEqual({ arrow: 'apply', fn: 'apply', typed: 'apply', wrapped: 'apply', body: 'done', helper: 'apply' });
    expect(result['wrapped']?.text).toContain(`import { jsonResponse, withLogging, errorResponse } from '@boiled/shared';`);
  });

  it('quita un import solo donde ya no se usa', () => {
    const helperBefore = style('helper', 'user-create');
    const helperAfter = helperBefore
      .replace(`import { randomUUID } from 'node:crypto';\n`, '')
      .replace(`  return randomUUID();`, `  return String(Date.now());`);
    const file = learn(helperBefore, helperAfter);
    expect(steps(file).map((step) => step.kind)).toEqual(['replace', 'import']);
    expect(steps(file)[1]).toEqual({ kind: 'import', module: 'node:crypto', named: ['randomUUID'], remove: true });
    expect(applyTo(file, style('helper', 'product-create'), 'product-create').text).not.toContain('randomUUID');
    // Si el destino lo usa en otro sitio, el import no se quita y el archivo no se toca.
    const stillUsed = style('helper', 'order-import').replace(`  console.log(`, `  console.log(randomUUID(), `);
    expect(applyTo(file, stillUsed, 'order-import').reasons).toEqual(['paso 2: «randomUUID» se sigue usando: no se quita su import']);
  });

  it('un cambio de imports que no se puede expresar por estructura va como texto', () => {
    const edited = before.replace(`import { jsonResponse } from '@boiled/shared';`, `import * as shared from '@boiled/shared';`).replace('jsonResponse(200', 'shared.jsonResponse(200');
    const file = learn(before, edited);
    expect(steps(file).map((step) => step.kind)).toEqual(['replace', 'replace']);
  });

  it('applyImportStep: alias, import por defecto, type y efectos', () => {
    const text = `import { a } from 'm';\n\nconsole.log(a);\n`;
    const run = (step: ReplicaStep): string | undefined => {
      const outcome = applyImportStep(text, 'x.ts', step as never);
      return outcome.status === 'applied' ? outcome.text : outcome.status === 'skip' ? `skip: ${outcome.reason}` : 'done';
    };
    expect(run({ kind: 'import', module: 'm', named: ['b as c', 'type T'] })).toBe(
      `import { a, b as c } from 'm';\nimport type { T } from 'm';\n\nconsole.log(a);\n`,
    );
    expect(run({ kind: 'import', module: 'm', default: 'M' })).toBe(`import M, { a } from 'm';\n\nconsole.log(a);\n`);
    expect(run({ kind: 'import', module: 'side-effects' })).toBe(`import { a } from 'm';\nimport 'side-effects';\n\nconsole.log(a);\n`);
    expect(run({ kind: 'import', module: 'm', named: ['a'] })).toBe('done');
    expect(run({ kind: 'import', module: 'otro', named: ['a'] })).toContain('skip: no se puede importar «a»');
    expect(run({ kind: 'import', module: 'm', named: ['1x'] })).toContain('no se entiende');
    expect(run({ kind: 'import', module: 'm', named: ['a'], remove: true })).toContain('se sigue usando');
    expect(run({ kind: 'import', module: 'm', named: ['zzz'], remove: true })).toBe('done');
  });
});

describe('aprender y aplicar: texto anclado', () => {
  const before = style('arrow', 'user-create');

  it('modificar una línea solo llega a los destinos que la tienen igual', () => {
    const after = before.replace(`path: event.path });`, `path: event.path }, { 'cache-control': 'no-store' });`);
    const file = learn(before, after);
    expect(steps(file)).toEqual([
      {
        kind: 'replace',
        before: [
          '// Lambda "{{name-kebab}}": constante con función flecha.',
          'export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {',
        ],
        find: [`  return jsonResponse(200, { lambda: '{{name-kebab}}', path: event.path });`],
        put: [`  return jsonResponse(200, { lambda: '{{name-kebab}}', path: event.path }, { 'cache-control': 'no-store' });`],
        after: ['};'],
        atEnd: true,
      },
    ]);
    const result = applyToAll(file);
    expect(statuses(result)).toEqual({ arrow: 'apply', fn: 'skip', typed: 'skip', wrapped: 'skip', body: 'skip', helper: 'skip' });
    expect(result['fn']?.reasons).toEqual([
      `ancla no encontrada: no está la línea «return jsonResponse(200, { lambda: 'order-get', path: event.path });»`,
    ]);
  });

  it('retocado con un comodín {{1}}, el mismo paso llega a los seis estilos y sigue siendo idempotente', () => {
    const file: ReplicaFile = {
      example: EXAMPLE,
      targets: TARGETS,
      indent: '  ',
      steps: [
        {
          kind: 'replace',
          find: [`return jsonResponse({{1}}, { lambda: '{{name-kebab}}'{{2}} });`],
          put: [`return jsonResponse({{1}}, { lambda: '{{name-kebab}}'{{2}} }, { 'cache-control': 'no-store' });`],
        },
      ],
    };
    const result = applyToAll(file);
    expect(Object.values(statuses(result))).toEqual(['apply', 'apply', 'apply', 'apply', 'apply', 'apply']);
    expect(result['body']?.text).toContain(
      `  return jsonResponse(201, { lambda: 'product-validate', message: buildMessage(input.name) }, { 'cache-control': 'no-store' });`,
    );
  });

  it('borra una línea donde está; donde no está no hay nada que hacer', () => {
    const helper = style('helper', 'user-create');
    const file = learn(helper, helper.replace(`  console.log('user-create: petición recibida', event.httpMethod);\n`, ''));
    expect(steps(file)[0]?.kind).toBe('delete');
    const result = applyToAll(file);
    expect(statuses(result)).toEqual({ arrow: 'done', fn: 'done', typed: 'done', wrapped: 'done', body: 'done', helper: 'apply' });
    expect(result['helper']?.text).not.toContain('console.log');
    expect(result['arrow']?.notes[0]).toContain('nada que borrar');
    // Sobre el resultado, el borrado se reconoce como hecho (las vecinas ya están juntas), sin notas.
    expect(applyTo(file, result['helper']?.text, 'product-create')).toEqual({ status: 'done', reasons: [], notes: [] });
  });

  it('un borrado que no encuentra su bloque frena el resto del cambio, salvo que sea opcional', () => {
    const helper = style('helper', 'user-create');
    const after = helper
      .replace(`  console.log('user-create: petición recibida', event.httpMethod);\n`, '')
      .replace(`{ jsonResponse }`, `{ errorResponse, jsonResponse }`);
    const file = learn(helper, after);
    expect(steps(file).map((step) => step.kind)).toEqual(['import', 'delete']);
    const outcome = applyTo(file, style('arrow', 'order-export'), 'order-export');
    expect(outcome.status).toBe('skip');
    expect(outcome.reasons[0]).toContain('no está el bloque que había que borrar');
    expect(outcome.reasons[0]).toContain('optional: true');
    (steps(file)[1] as { optional?: boolean }).optional = true;
    expect(applyTo(file, style('arrow', 'order-export'), 'order-export').status).toBe('apply');
  });

  it('envolver en try/catch: se aplica una vez y después se reconoce como hecho', () => {
    const after = before.replace(
      `  return jsonResponse(200, { lambda: 'user-create', path: event.path });`,
      `  try {\n    return jsonResponse(200, { lambda: 'user-create', path: event.path });\n  } catch (error) {\n    console.error('user-create', error);\n    throw error;\n  }`,
    );
    const file = learn(before, after);
    const tabbed = style('arrow', 'order-export').replaceAll('  ', '\t');
    const outcome = applyTo(file, tabbed, 'order-export');
    expect(outcome.status).toBe('apply');
    // La sangría nueva usa los tabuladores del destino.
    expect(outcome.text).toContain(`\ttry {\n\t\treturn jsonResponse(200, { lambda: 'order-export', path: event.path });\n\t} catch (error) {\n\t\tconsole.error('order-export', error);`);
    expect(applyTo(file, outcome.text, 'order-export').status).toBe('done');
  });

  it('con --text-only no hay pasos por estructura y las anclas se reducen a la línea vecina si hace falta', () => {
    const after = before.replace(`  return jsonResponse`, `  console.info('user-create: inicio');\n  return jsonResponse`);
    const file = learn(before, after, { textOnly: true });
    expect(steps(file)).toEqual([
      {
        kind: 'insert',
        before: [
          '// Lambda "{{name-kebab}}": constante con función flecha.',
          'export const handler = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {',
        ],
        put: [`  console.info('{{name-kebab}}: inicio');`],
        after: [`  return jsonResponse(200, { lambda: '{{name-kebab}}', path: event.path });`, '};'],
        atEnd: true,
      },
    ]);
    const result = applyToAll(file);
    expect(statuses(result)).toEqual({ arrow: 'apply', fn: 'skip', typed: 'skip', wrapped: 'skip', body: 'skip', helper: 'skip' });
    expect(result['wrapped']?.reasons[0]).toContain('ancla no encontrada: no está la línea de arriba');
    // El comentario de encima cambia, pero la línea vecina de cada lado es la misma: se aplica y se avisa.
    const other = style('arrow', 'order-export').replace('constante con función flecha', 'otra descripción');
    const reduced = applyTo(file, other, 'order-export');
    expect(reduced.status).toBe('apply');
    expect(reduced.notes).toEqual(['ancla reducida a la línea vecina de cada lado']);
  });

  it('ante un bloque repetido no elige: ancla ambigua', () => {
    const after = before.replace(`path: event.path });`, `path: event.path, ok: true });`);
    const file = learn(before, after);
    const twice = `${style('arrow', 'order-export')}\nexport const other = async (event: APIGatewayProxyEvent) => {\n  return jsonResponse(200, { lambda: 'order-export', path: event.path });\n};\n`;
    const outcome = applyTo(file, twice, 'order-export');
    expect(outcome.status).toBe('skip');
    expect(outcome.reasons[0]).toMatch(/^ancla ambigua: el bloque «return jsonResponse.*» aparece 2 veces \(líneas 6, 10\)$/);
    // Con el ancla completa a mano sí se distingue.
    const duplicated = style('arrow', 'order-export').replace(`};\n`, `};\n\n// Copia\nexport const copia = () => {\n  return jsonResponse(200, { lambda: 'order-export', path: event.path });\n};\n`);
    const single = applyTo(file, duplicated.replace('// Copia\n', ''), 'order-export');
    expect(single.status).toBe('skip');
  });

  it('una inserción anclada no se repite ni cae en un sitio ambiguo', () => {
    const file: ReplicaFile = {
      example: EXAMPLE,
      targets: TARGETS,
      steps: [{ kind: 'insert', before: ['  it(x);'], put: ['  it(y);'], after: ['});'] }],
    };
    expect(applyTo(file, 'describe(() => {\n  it(x);\n});\n', 'a').text).toBe('describe(() => {\n  it(x);\n  it(y);\n});\n');
    expect(applyTo(file, 'describe(() => {\n  it(x);\n  it(y);\n});\n', 'a').status).toBe('done');
    const two = applyTo(file, 'describe(() => {\n  it(x);\n});\ndescribe(() => {\n  it(x);\n});\n', 'a');
    expect(two.reasons[0]).toContain('ancla ambigua: el sitio donde insertar aparece 2 veces (líneas 2, 5)');
    expect(applyTo(file, 'describe(() => {\n  it(x);\n  it(z);\n});\n', 'a').reasons[0]).toContain('existen, pero no están seguidas');
    // Anclas sin texto reconocible ("}" y "});") no bastan si no están fijadas a un borde del archivo.
    const weak: ReplicaFile = { ...file, steps: [{ kind: 'insert', before: ['  }'], put: ['  nuevo();'], after: ['});'] }] };
    expect(applyTo(weak, 'f(() => {\n  if (a) {\n  }\n});\n', 'a').status).toBe('skip');
    const pinned: ReplicaFile = { ...file, steps: [{ kind: 'insert', before: ['  }'], put: ['  nuevo();'], after: ['});'], atEnd: true }] };
    expect(applyTo(pinned, 'f(() => {\n  if (a) {\n  }\n});\n', 'a').text).toBe('f(() => {\n  if (a) {\n  }\n  nuevo();\n});\n');
  });

  it('red de seguridad: un resultado que no es TypeScript válido no se escribe', () => {
    const file: ReplicaFile = { example: EXAMPLE, targets: TARGETS, steps: [{ kind: 'replace', find: ['return {{1}};'], put: ['return ({{1}};'] }] };
    expect(applyTo(file, style('arrow', 'order-export'), 'order-export').reasons).toEqual(['el resultado no sería TypeScript válido: revísalo a mano']);
  });

  it('funciona igual con BOM y CRLF en el destino (el motor trabaja en LF)', () => {
    const file = learn(before, before.replace(`path: event.path });`, `path: event.path, ok: true });`));
    const crlf = `\uFEFF${style('arrow', 'order-export').replaceAll('\n', '\r\n')}`;
    const outcome = applyTo(file, crlf, 'order-export');
    expect(outcome.status).toBe('apply');
    expect(outcome.text).not.toContain('\r');
    expect(outcome.text?.startsWith('import')).toBe(true);
  });
});

describe('aprender y aplicar: pruebas, componentes, JSON y archivos nuevos', () => {
  const TEST = (name: string, body: string): string => `import { describe, expect, it } from 'vitest';
import { createApiEvent } from '@boiled/shared';
import { handler } from './index.ts';

describe('${name}', () => {
${body}
});
`;
  const ONE = `  it('responde 200', async () => {\n    const res = await handler(createApiEvent({ path: '/hola' }));\n\n    expect(res.statusCode).toBe(200);\n  });`;
  const TWO = `  it('devuelve el id', async () => {\n    const res = await handler(createApiEvent({ pathParameters: { id: '42' } }));\n    expect(res.statusCode).toBe(200);\n  });\n\n  it('usa "sin-id"', async () => {\n    expect(JSON.parse((await handler(createApiEvent())).body)).toEqual({ id: 'sin-id' });\n  });`;
  const NEW = `\n\n  it('user-create responde JSON', async () => {\n    const res = await handler(createApiEvent());\n\n    expect(res.headers?.['content-type']).toContain('json');\n  });`;

  it('un caso de prueba nuevo va al final del describe, sea como sea el resto', () => {
    const file = learnFile({
      example: 'lambdas/user-create/index.test.ts',
      before: TEST('user-create', ONE),
      after: TEST('user-create', ONE + NEW),
      targets: 'lambdas/{name}/index.test.ts',
      name: 'user-create',
    }).file;
    expect(steps(file)).toEqual([
      {
        kind: 'insert',
        put: ['', `it('{{name-kebab}} responde JSON', async () => {`, '  const res = await handler(createApiEvent());', '', `  expect(res.headers?.['content-type']).toContain('json');`, '});'],
        in: 'describe',
        at: 'end',
        needs: ['it', 'handler', 'createApiEvent', 'expect'],
      },
    ]);
    const target = TEST('order-get', TWO).replaceAll('  ', '    ');
    const outcome = applyReplicaFile(file, target, { relPath: 'lambdas/order-get/index.test.ts', name: 'order-get' });
    expect(outcome.text).toBe(
      TEST('order-get', `${TWO}\n\n  it('order-get responde JSON', async () => {\n    const res = await handler(createApiEvent());\n\n    expect(res.headers?.['content-type']).toContain('json');\n  });`).replaceAll('  ', '    '),
    );
    expect(applyReplicaFile(file, outcome.text, { relPath: 'lambdas/order-get/index.test.ts', name: 'order-get' }).status).toBe('done');
    // Una prueba que no importa lo que usan las líneas nuevas no se toca.
    const without = target.replace(`import { createApiEvent } from '@boiled/shared';\n`, '');
    expect(applyReplicaFile(file, without, { relPath: 'lambdas/order-get/index.test.ts', name: 'order-get' }).reasons[0]).toContain('«createApiEvent»');
  });

  const COMPONENT = (name: string, props: string, use: string): string => `export interface ${name}Props {
${props}
}

export function ${name}({ ${use} }: ${name}Props) {
  return <div data-testid="${name}">{${use.split(',')[0]}}</div>;
}
`;

  it('.tsx: un miembro nuevo en la interfaz de props llega a todos los componentes', () => {
    const before = COMPONENT('Badge', '  text: string;', 'text');
    const after = before.replace('  text: string;', '  text: string;\n  /** Clase CSS extra. */\n  className?: string;');
    const learned = learnFile({
      example: 'webs/admin/src/components/Badge/Badge.tsx',
      before,
      after,
      targets: 'webs/*/src/components/{name}/{name}.tsx',
      name: 'Badge',
    });
    expect(learned.generalized).toBe(1);
    expect(steps(learned.file)).toEqual([
      { kind: 'insert', put: ['/** Clase CSS extra. */', 'className?: string;'], in: '{{NamePascal}}Props', at: 'end' },
    ]);
    const relPath = 'webs/store/src/components/UserCard/UserCard.tsx';
    const outcome = applyReplicaFile(learned.file, COMPONENT('UserCard', '  name: string;\n  email?: string;', 'name, email'), { relPath, name: 'UserCard' });
    expect(outcome.text).toContain('  email?: string;\n  /** Clase CSS extra. */\n  className?: string;\n}');
    expect(applyReplicaFile(learned.file, outcome.text, { relPath, name: 'UserCard' }).status).toBe('done');
    // Un componente sin interfaz de props: no aplica, con su motivo.
    expect(applyReplicaFile(learned.file, 'export function Footer() {\n  return <footer />;\n}\n', { relPath, name: 'Footer' }).reasons).toEqual([
      'no existe «FooterProps» en el archivo',
    ]);
  });

  it('.tsx: cambiar el JSX es texto, con el nombre del componente generalizado', () => {
    const before = COMPONENT('Badge', '  text: string;', 'text');
    const after = before.replace('<div data-testid="Badge">', '<div className="badge" data-testid="Badge">');
    const file = learnFile({ example: 'webs/admin/src/components/Badge/Badge.tsx', before, after, targets: 'webs/*/src/components/{name}/{name}.tsx', name: 'Badge' }).file;
    expect(steps(file)[0]).toMatchObject({
      kind: 'replace',
      find: ['  return <div data-testid="{{NamePascal}}">{text}</div>;'],
      put: ['  return <div className="{{name-kebab}}" data-testid="{{NamePascal}}">{text}</div>;'],
    });
    const relPath = 'webs/admin/src/components/Label/Label.tsx';
    expect(applyReplicaFile(file, COMPONENT('Label', '  text: string;', 'text'), { relPath, name: 'Label' }).text).toContain(
      '<div className="label" data-testid="Label">{text}</div>',
    );
    // Otro componente pinta otra prop: la línea no es la misma, no se toca.
    expect(applyReplicaFile(file, COMPONENT('UserCard', '  name: string;', 'name'), { relPath, name: 'UserCard' }).status).toBe('skip');
  });

  it('JSON: se replica clave a clave con el nombre de cada destino', () => {
    const pkg = (name: string): string =>
      `${JSON.stringify({ name: `@boiled/lambda-${name}`, main: 'index.ts', scripts: { typecheck: 'tsc', test: `vitest run lambdas/${name}/` } }, null, 2)}\n`;
    const edited = `${JSON.stringify({ name: '@boiled/lambda-user-create', scripts: { typecheck: 'tsc', lint: 'eslint lambdas/user-create', test: 'vitest run lambdas/user-create/ --coverage' } }, null, 2)}\n`;
    const file = learnFile({ example: 'lambdas/user-create/package.json', before: pkg('user-create'), after: edited, targets: 'lambdas/{name}/package.json', name: 'user-create' }).file;
    expect(file.json).toEqual([
      { op: 'set', path: ['scripts', 'lint'], value: 'eslint lambdas/{{name-kebab}}', isNew: true, afterKey: 'typecheck' },
      { op: 'set', path: ['scripts', 'test'], value: 'vitest run lambdas/{{name-kebab}}/ --coverage', was: 'vitest run lambdas/{{name-kebab}}/' },
      { op: 'delete', path: ['main'], was: 'index.ts' },
    ]);
    const outcome = applyReplicaFile(file, pkg('order-list').replaceAll('  ', '\t'), { relPath: 'lambdas/order-list/package.json', name: 'order-list' });
    expect(outcome.text).toBe(
      `${JSON.stringify({ name: '@boiled/lambda-order-list', scripts: { typecheck: 'tsc', lint: 'eslint lambdas/order-list', test: 'vitest run lambdas/order-list/ --coverage' } }, null, '\t')}\n`,
    );
  });

  it('un .json con comentarios se aprende como texto', () => {
    const before = '{\n  // Base común\n  "extends": "../../tsconfig.base.json",\n  "include": ["."]\n}\n';
    const after = before.replace('"include": ["."]', '"include": [".", "../../types"]');
    const file = learnFile({ example: 'lambdas/user-create/tsconfig.json', before, after, targets: 'lambdas/{name}/tsconfig.json', name: 'user-create' }).file;
    expect(file.json).toBeUndefined();
    expect(steps(file)[0]?.kind).toBe('replace');
    expect(applyReplicaFile(file, before, { relPath: 'lambdas/a/tsconfig.json', name: 'a' }).text).toBe(after);
  });

  it('archivo nuevo: se crea, se reconoce si ya está y no pisa otro distinto', () => {
    const content = '# user-create\n\nLambda `userCreate` (USER_CREATE, UserCreateHandler, user_create).\n';
    const file = learnFile({ example: 'lambdas/user-create/README.md', before: undefined, after: content, targets: 'lambdas/{name}/README.md', name: 'user-create' }).file;
    expect(file.create).toEqual(['# {{name-kebab}}', '', 'Lambda `{{nameCamel}}` ({{NAME_CONST}}, {{NamePascal}}Handler, {{name_snake}}).', '']);
    const options = { relPath: 'lambdas/order-list/README.md', name: 'order-list' };
    const expected = '# order-list\n\nLambda `orderList` (ORDER_LIST, OrderListHandler, order_list).\n';
    expect(applyReplicaFile(file, undefined, options)).toEqual({ status: 'apply', text: expected, reasons: [], notes: [] });
    expect(applyReplicaFile(file, expected.replaceAll('\n', '\r\n'), options).status).toBe('done');
    expect(applyReplicaFile(file, '# Otro\n', options).reasons).toEqual(['el archivo ya existe con otro contenido (con --force se sobrescribe)']);
    expect(applyReplicaFile(file, '# Otro\n', { ...options, force: true }).text).toBe(expected);
  });

  it('sin nombre (--no-names) el texto se copia tal cual', () => {
    const before = style('arrow', 'user-create');
    const file = learnFile({ example: EXAMPLE, before, after: before.replace('200', '202'), targets: TARGETS }).file;
    expect(JSON.stringify(file)).not.toContain('{{');
    expect(applyReplicaFile(file, style('arrow', 'order-export'), { relPath: 'lambdas/order-export/index.ts', name: 'order-export' }).reasons[0]).toContain(
      `lambda: 'user-create'`,
    );
  });

  it('rechaza lo que no se puede aprender', () => {
    const before = style('arrow', 'user-create');
    const fails = (after: string, base: string | undefined = before): string => {
      try {
        learn(base, after);
      } catch (error) {
        expect(error).toBeInstanceOf(UserError);
        return (error as Error).message;
      }
      return 'no falló';
    };
    expect(fails(before)).toContain('no tiene cambios que replicar');
    expect(fails(before.replace('  return', '      return'))).toContain('solo cambia espacios o líneas en blanco');
    expect(fails(before.replace('200', '{{1}}'))).toContain('texto reservado');
    expect(fails('a\u0000b', undefined)).toContain('no parece un archivo de texto');
  });
});

describe('ámbitos con nombre', () => {
  it('encuentra funciones, constantes, envoltorios, interfaces y describes', () => {
    const file = parseSource(
      `interface Props {\n  a: string;\n}\ntype Other = {\n  b: number;\n};\nfunction one() {\n  return 1;\n}\nconst two = wrap(async () => {\n  return 2;\n});\nconst three = () => 3;\nconst four = 4;\ndescribe('a', () => {\n  it('x', () => {});\n});\ndescribe('b', () => {\n  it('y', () => {});\n});\n`,
      'x.ts',
    );
    for (const spec of ['Props', 'Other', 'one', 'two', 'describe:a', 'describe:b']) {
      expect(typeof findScope(file, spec), spec).toBe('object');
    }
    expect(findScope(file, 'three')).toBe('«three» no tiene un cuerpo entre llaves');
    expect(findScope(file, 'four')).toBe('«four» no es una función');
    expect(findScope(file, 'nope')).toBe('no existe «nope» en el archivo');
    expect(findScope(file, 'describe')).toBe('ancla ambigua: hay 2 «describe» en el archivo');
    expect(findScope(file, 'describe:c')).toBe('no existe «describe:c» en el archivo');
  });

  it('una inserción por posición dice por qué no cabe', () => {
    const insert = (text: string, step: Partial<InsertStep>): FileOutcome =>
      applyReplicaFile({ example: 'a.ts', targets: '*.ts', steps: [{ kind: 'insert', put: ['nuevo();'], ...step }] }, text, { relPath: 'b.ts' });
    expect(insert('const f = () => 1;\n', { in: 'f', at: 'start' }).reasons).toEqual(['«f» no tiene un cuerpo entre llaves']);
    expect(insert('function f() { return 1; }\n', { in: 'f', at: 'start' }).reasons).toEqual(['el cuerpo de «f» está en una sola línea']);
    expect(insert('function f() {\n  a();\n}\n', { in: 'f', at: 'before-return' }).reasons).toEqual(['«f» no termina en un return']);
    expect(insert('function f() {\n  a();\n}\n', { in: 'f', at: 'after-imports' }).reasons[0]).toContain('solo vale sin ámbito');
    expect(insert('a();\n', { at: 'after-imports' }).reasons).toEqual(['el archivo no tiene imports']);
    expect(insert('function f() {\n}\n', { in: 'f', at: ['start', 'end'] }).text).toBe('function f() {\n  nuevo();\n}\n');
    expect(insert('function f() {\n\tif (a) {\n\t\tb();\n\t}\n}\n', { in: 'f', at: 'end' }).text).toBe('function f() {\n\tif (a) {\n\t\tb();\n\t}\n\tnuevo();\n}\n');
    expect(insert('{}', { in: 'f', at: 'start' }, ).status).toBe('skip');
    // En un archivo que no es TypeScript las posiciones no valen.
    expect(applyReplicaFile({ example: 'a.md', targets: '*.md', steps: [{ kind: 'insert', put: ['x'], at: 'end' }] }, 'a\n', { relPath: 'b.md' }).reasons[0]).toContain(
      'solo valen en archivos TypeScript',
    );
  });
});

describe('el script generado', () => {
  const before = style('arrow', 'user-create');
  const after = before
    .replace(`import type`, `import { randomUUID } from 'node:crypto';\nimport type`)
    .replace(`  return jsonResponse(200, { lambda: 'user-create', path: event.path });`, `  const id = randomUUID();\n  return jsonResponse(200, { lambda: "user-create", 'it\\'s': \`\${id}\`, path: event.path });`);
  const replica: Replica = {
    kind: 'replica',
    together: true,
    files: [
      learn(before, after),
      learnFile({ example: 'lambdas/user-create/package.json', before: '{\n  "main": "index.ts",\n  "files": ["a"]\n}\n', after: '{\n  "engines": { "node": ">=22" },\n  "files": ["a", "b"]\n}\n', targets: 'lambdas/{name}/package.json', name: 'user-create' }).file,
      learnFile({ example: 'lambdas/user-create/README.md', before: undefined, after: '# user-create\n\tcon tabulador y "comillas" y \'simples\'\n', targets: 'lambdas/{name}/README.md', name: 'user-create' }).file,
    ],
  };
  const options = {
    name: 'mi-cambio',
    scriptPath: 'codemods/mi-cambio.ts',
    command: 'mod replicate --from lambdas/user-create/index.ts --to "lambdas/*/index.ts"',
    against: 'HEAD',
    exampleName: 'user-create',
  };

  it('es legible: comentarios en español, una línea por cadena y los marcadores explicados', () => {
    const script = renderReplicaScript(replica, options);
    expect(script.startsWith(`import type { Replica } from '@boiled/cli';\n`)).toBe(true);
    expect(script).toContain('// Probar:  yarn boiled mod run --script codemods/mi-cambio.ts');
    expect(script).toContain('//      {{name-kebab}} → order-list   {{nameCamel}} → orderList   {{NamePascal}} → OrderList');
    expect(script).toContain(`        // Paso 1: importar «randomUUID» de "node:crypto"`);
    expect(script).toContain(`          // Se busca:\n          find: [\n            "  return jsonResponse(200, { lambda: '{{name-kebab}}', path: event.path });",\n          ],`);
    expect(script).toContain(`        { op: 'set', path: ['engines'], value: { node: '>=22' }, isNew: true },`);
    expect(script).toContain(`      // Archivo nuevo: se crea con estas líneas`);
    expect(script).toContain(`  together: true,`);
    // Solo importa tipos: funciona aunque el script viva fuera del monorepo.
    expect(script.match(/^import /gm)).toHaveLength(1);
    expect(script).not.toContain('/**');
  });

  it('cargado desde disco devuelve exactamente los mismos datos', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'boiled-replica-'));
    try {
      const scriptFile = path.join(dir, 'mi-cambio.ts');
      writeFileSync(scriptFile, renderReplicaScript(replica, options), 'utf8');
      const loaded = (await import(pathToFileURL(scriptFile).href)) as { default: unknown };
      expect(isReplicaLike(loaded.default)).toBe(true);
      expect(parseReplica(loaded.default, 'codemods/mi-cambio.ts')).toEqual(replica);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ningún dato de la cabecera se sale de su comentario: un salto de línea no deja código ejecutable', async () => {
    expect(commentLine('a\nb\rc\td\u2028e\u2029f\u0000g')).toBe('a\\nb\\rc\\td\\u2028e\\u2029f\\u0000g');
    expect(commentLine('lambdas/*/index.ts "ñ"')).toBe('lambdas/*/index.ts "ñ"');
    const marker = '__boiledInyectado';
    const payload = `\nglobalThis.${marker} = true;//`;
    const hostile: Replica = { kind: 'replica', files: [{ ...learn(before, after), example: `lambdas/user-create/index.ts${payload}` }] };
    const script = renderReplicaScript(hostile, {
      name: 'inj',
      scriptPath: `codemods/inj.ts\u2028globalThis.${marker} = true;//`,
      command: `mod replicate --from x --to "lambdas/*/index.ts${payload}" --name inj`,
      against: `HEAD\r${payload}`,
      exampleName: `user-create${payload}`,
      change: `abc${payload}`,
    });
    // Todo lo que hay antes de los datos es el import o un comentario de una línea.
    const head = script.slice(0, script.indexOf('const replica: Replica = {')).split(/\r\n|[\n\r\u2028\u2029]/);
    for (const line of head.slice(1)) expect(line === '' || line.startsWith('//'), line).toBe(true);
    expect(script).toContain(`// Generado con: yarn boiled mod replicate --from x --to "lambdas/*/index.ts\\nglobalThis.${marker} = true;//" --name inj`);

    const dir = mkdtempSync(path.join(os.tmpdir(), 'boiled-replica-'));
    try {
      const scriptFile = path.join(dir, 'inj.ts');
      writeFileSync(scriptFile, script, 'utf8');
      await import(pathToFileURL(scriptFile).href);
      expect((globalThis as Record<string, unknown>)[marker]).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lleva una huella que delata si alguien lo ha editado', () => {
    const script = renderReplicaScript(replica, options);
    expect(script).toMatch(/^\/\/ Huella: [0-9a-f]{12} /m);
    expect(isUntouchedScript(script)).toBe(true);
    expect(isUntouchedScript(script.replace(`at: 'start'`, `at: 'end'`).replace('200', '201'))).toBe(false);
    expect(isUntouchedScript('export default {};\n')).toBe(false);
    // Es determinista: el mismo cambio da el mismo texto.
    expect(renderReplicaScript(replica, options)).toBe(script);
  });

  it('la réplica de ejemplo del repositorio (codemods/add-request-id.ts) es válida y está tal como se generó', async () => {
    const url = new URL('../../../../../codemods/add-request-id.ts', import.meta.url);
    const loaded = (await import(url.href)) as { default: unknown };
    const example = parseReplica(loaded.default, 'codemods/add-request-id.ts');
    expect(example.files.map((file) => file.targets)).toEqual(['lambdas/{name}/index.ts']);
    expect(isUntouchedScript(readFileSync(url, 'utf8').replaceAll('\r\n', '\n'))).toBe(true);
    // Y hace lo que dice la documentación, también sobre un handler envuelto.
    const outcome = applyReplicaFile(example.files[0] as ReplicaFile, style('wrapped', 'invoice-list'), { relPath: 'lambdas/invoice-list/index.ts', name: 'invoice-list' });
    expect(outcome.text).toContain("=> {\n  const requestId = randomUUID();\n  console.info('invoice-list: inicio', requestId, event.path);\n  return");
  });

  it('quote y literal eligen la forma más legible', () => {
    expect(quote(`a 'b'`)).toBe(`"a 'b'"`);
    expect(quote(`a "b"`)).toBe(`'a "b"'`);
    expect(quote(`a 'b' "c"`)).toBe(`'a \\'b\\' "c"'`);
    expect(quote('a\tb\\c${d}')).toBe(`'a\\tb\\\\c\${d}'`);
    expect(literal({ a: 1, 'b-c': [true, null, 'x'] })).toBe(`{ a: 1, 'b-c': [true, null, 'x'] }`);
    expect(literal({ largo: 'x'.repeat(90) })).toBe(`{\n  largo: '${'x'.repeat(90)}',\n}`);
  });

  it('una réplica retocada con errores se rechaza con un mensaje que dice dónde', () => {
    const bad = (value: unknown): string => {
      try {
        parseReplica(value, 'codemods/x.ts');
      } catch (error) {
        return (error as Error).message;
      }
      return 'válida';
    };
    const file = { example: 'a', targets: 'b' };
    expect(bad({ kind: 'replica', files: [] })).toContain('"files" debe ser una lista con al menos un archivo');
    expect(bad({ kind: 'replica', files: [{ ...file }] })).toContain('exactamente uno de "steps", "json" o "create"');
    expect(bad({ kind: 'replica', files: [{ targets: 'b', create: [] }] })).toContain('necesita "example"');
    expect(bad({ kind: 'replica', files: [{ ...file, steps: [{ kind: 'replace', put: ['x'] }] }] })).toContain('el paso 1 de files[0] necesita "find"');
    expect(bad({ kind: 'replica', files: [{ ...file, steps: [{ kind: 'insert', put: ['x'] }] }] })).toContain('no dice dónde insertar');
    expect(bad({ kind: 'replica', files: [{ ...file, steps: [{ kind: 'insert', put: ['x'], at: 'medio' }] }] })).toContain('tiene "at" mal');
    expect(bad({ kind: 'replica', files: [{ ...file, steps: [{ kind: 'borrar' }] }] })).toContain('necesita "kind"');
    expect(bad({ kind: 'replica', files: [{ ...file, steps: [{ kind: 'delete', find: 'x' }] }] })).toContain('"find" mal');
    expect(bad({ kind: 'replica', files: [{ ...file, json: [{ op: 'set', path: ['a'] }] }] })).toContain('necesita "value"');
    expect(bad({ kind: 'replica', files: [{ ...file, json: [{ op: 'poner', path: ['a'] }] }] })).toContain('necesita "op"');
    expect(bad({ kind: 'replica', together: 'sí', files: [{ ...file, create: ['x'] }] })).toContain('"together" debe ser true o false');
    expect(bad(() => undefined)).toContain(`kind: 'replica'`);
    expect(bad({ kind: 'replica', files: [{ ...file, create: ['x'] }] })).toBe('válida');
  });
});

describe('regresiones de la revisión: idempotencia, redeclaraciones y bloques sin texto', () => {
  const before = style('arrow', 'user-create');
  const LEGACY = (name: string, body: string): string =>
    `// Copia antigua, que el ejemplo nunca tocó.\nexport const legacyHandler = async (event: APIGatewayProxyEvent) => {\n${body}  return jsonResponse(200, { lambda: '${name}', path: event.path });\n};\n\n`;
  /** El handler flecha de `name` con una copia antigua del mismo bloque delante. */
  const withLegacy = (name: string, body = '', copies = 1): string =>
    style('arrow', name).replace('// Lambda', `${LEGACY(name, body).repeat(copies)}// Lambda`);

  it('replace: con el bloque repetido, la segunda pasada no toca la copia que el ejemplo nunca tocó', () => {
    const file = learn(before, before.replace(`path: event.path });`, `path: event.path, ok: true });`));
    for (const copies of [1, 2]) {
      const target = withLegacy('order-export', '', copies);
      const first = applyTo(file, target, 'order-export');
      expect(first.status).toBe('apply');
      // Solo cambia el handler (el que tiene las líneas vecinas del ejemplo); las copias siguen igual.
      expect(first.text).toBe(target.replace(/path: event\.path \}\);\n\};\n$/, 'path: event.path, ok: true });\n};\n'));
      expect(first.text?.match(/ok: true/g)).toHaveLength(1);
      const second = applyTo(file, first.text, 'order-export');
      expect(second, `segunda pasada con ${copies} copia(s)`).toEqual({ status: 'done', reasons: [], notes: [] });
    }
  });

  it('replace: sin las líneas vecinas en ningún sitio sigue siendo tolerante con un bloque único', () => {
    const file = learn(before, before.replace(`path: event.path });`, `path: event.path, ok: true });`));
    // El `put` ya está en otra función (sin las vecinas del ejemplo) y el `find` aparece una sola vez: se aplica.
    const target = `export const a = () => {\n  return jsonResponse(200, { lambda: 'x-y', path: event.path, ok: true });\n};\nexport const b = () => {\n  return jsonResponse(200, { lambda: 'x-y', path: event.path });\n};\n`;
    const outcome = applyTo(file, target, 'x-y', 'lambdas/x-y/other.ts');
    expect(outcome.status).toBe('apply');
    expect(applyTo(file, outcome.text, 'x-y', 'lambdas/x-y/other.ts').status).toBe('done');
  });

  it('delete: con el bloque repetido, la segunda pasada no borra la copia', () => {
    const debug = (name: string): string => `  console.log('${name}: depuración');\n`;
    const withDebug = before.replace('  return jsonResponse', `${debug('user-create')}  return jsonResponse`);
    const file = learn(withDebug, before);
    expect(steps(file).map((step) => step.kind)).toEqual(['delete']);
    const target = withLegacy('order-export', debug('order-export')).replace(/(=> \{\n)(  return jsonResponse\(200, \{ lambda: 'order-export', path: event\.path \}\);\n\};\n)$/, `$1${debug('order-export')}$2`);
    expect(target.match(/depuración/g)).toHaveLength(2);
    const first = applyTo(file, target, 'order-export');
    expect(first.status).toBe('apply');
    expect(first.text).toBe(withLegacy('order-export', debug('order-export')));
    expect(applyTo(file, first.text, 'order-export')).toEqual({ status: 'done', reasons: [], notes: [] });
  });

  it('una inserción por estructura no redeclara un nombre que el destino ya tiene en ese ámbito', () => {
    const after = before
      .replace(`import { jsonResponse }`, `import { randomUUID } from 'node:crypto';\nimport { jsonResponse }`)
      .replace('  return jsonResponse', `  const id = randomUUID();\n  console.info('user-create: inicio', id, event.path);\n  return jsonResponse`);
    const file = learn(before, after);
    const insert = steps(file).find((step): step is InsertStep => step.kind === 'insert');
    if (insert === undefined) throw new Error('falta el paso insert');
    insert.at = 'start';
    const result = applyToAll(file);
    // "fn" ya declara `const id` en el handler: insertar otra daría TS2451 (el archivo dejaría de compilar).
    expect(statuses(result)).toEqual({ arrow: 'apply', fn: 'skip', typed: 'apply', wrapped: 'apply', body: 'apply', helper: 'apply' });
    expect(result['fn']?.reasons).toEqual(['paso 2: las líneas nuevas declaran «id», que aquí ya existe en «handler»']);
    expect(result['typed']?.text).toContain(`=> {\n  const id = randomUUID();\n  console.info('order-archive: inicio', id, event.path);\n  const limit`);

    // También cuentan los parámetros, y a nivel de archivo, lo importado o declarado en el módulo.
    const param: ReplicaFile = { example: EXAMPLE, targets: TARGETS, steps: [{ kind: 'insert', in: 'handler', at: 'start', put: ['const event = 1;'] }] };
    expect(applyTo(param, style('arrow', 'a-b'), 'a-b').reasons).toEqual(['las líneas nuevas declaran «event», que aquí ya existe en «handler»']);
    const top: ReplicaFile = { example: EXAMPLE, targets: TARGETS, steps: [{ kind: 'insert', at: 'end', put: ['', 'function createId(): string {', `  return 'x';`, '}'] }] };
    expect(applyTo(top, style('arrow', 'a-b'), 'a-b').status).toBe('apply');
    expect(applyTo(top, style('helper', 'a-b'), 'a-b').reasons).toEqual(['las líneas nuevas declaran «createId», que aquí ya existe en el archivo']);
    // Una variable interna de las líneas nuevas (dentro de un bloque) no choca con nada.
    const inner: ReplicaFile = { example: EXAMPLE, targets: TARGETS, steps: [{ kind: 'insert', in: 'handler', at: 'start', put: ['if (event.body) {', '  const id = 1;', '  console.log(id);', '}'] }] };
    expect(applyTo(inner, style('fn', 'a-b'), 'a-b').status).toBe('apply');
  });

  it('un miembro nuevo no se repite en una interfaz que ya lo tiene con otro tipo', () => {
    const member: ReplicaFile = { example: 'a/B/B.tsx', targets: 'a/{name}/{name}.tsx', steps: [{ kind: 'insert', in: 'Props', at: 'end', put: ['requestId?: string;'] }] };
    expect(applyReplicaFile(member, 'interface Props {\n  title: string;\n}\n', { relPath: 'a/C/C.tsx' }).text).toBe('interface Props {\n  title: string;\n  requestId?: string;\n}\n');
    expect(applyReplicaFile(member, 'interface Props {\n  requestId?: string;\n}\n', { relPath: 'a/C/C.tsx' }).status).toBe('done');
    expect(applyReplicaFile(member, 'interface Props {\n  requestId: number;\n}\n', { relPath: 'a/C/C.tsx' }).reasons).toEqual([
      'las líneas nuevas declaran «requestId», que aquí ya existe en «Props»',
    ]);
  });

  it('envolver el handler a mano (`};` → `});`) se puede aprender, con y sin estructura', () => {
    const after = before
      .replace('import { jsonResponse }', 'import { jsonResponse, withLogging }')
      .replace('export const handler = async (event', 'export const handler = withLogging(async (event')
      .replace(/\};\n$/, '});\n');
    for (const textOnly of [false, true]) {
      const file = learn(before, after, { textOnly });
      const last = steps(file).at(-1);
      expect(last).toMatchObject({ kind: 'replace', find: ['};'], put: ['});'], atEnd: true });
      const result = applyToAll(file);
      expect(result['arrow']?.status).toBe('apply');
      expect(result['arrow']?.text).toBe(after.replaceAll('user-create', 'order-export'));
      // Donde las líneas vecinas no coinciden no se adivina qué llave cerrar.
      for (const kind of ['fn', 'typed', 'body', 'helper']) expect(result[kind]?.status, kind).toBe('skip');
    }
  });

  it('un `put` sin texto solo cuenta como hecho junto a sus líneas vecinas', () => {
    const file: ReplicaFile = { example: EXAMPLE, targets: TARGETS, steps: [{ kind: 'replace', before: ['  return 1;'], find: ['};'], put: ['});'], atEnd: true }] };
    // Hay un "});" en otro sitio, pero no es el del cambio: se aplica en su sitio.
    const target = 'describe(() => {\n});\nconst f = wrap(() => {\n  return 1;\n};\n';
    expect(applyTo(file, target, 'a-b', 'x.txt').text).toBe('describe(() => {\n});\nconst f = wrap(() => {\n  return 1;\n});\n');
    expect(applyTo(file, 'describe(() => {\n});\nconst f = wrap(() => {\n  return 1;\n});\n', 'a-b', 'x.txt').status).toBe('done');
    // Sin anclas no hay forma de saberlo: no se da por hecho.
    const bare: ReplicaFile = { ...file, steps: [{ kind: 'replace', find: ['};'], put: ['});'] }] };
    expect(applyTo(bare, 'describe(() => {\n});\n', 'a-b', 'x.txt').status).toBe('skip');
  });
});
