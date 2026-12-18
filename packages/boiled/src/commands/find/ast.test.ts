import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';
import type { Match, UnitCount } from './shared.ts';

// Un archivo con un poco de todo, para probar los casos borde de cada búsqueda.
const UTIL = `import fs from 'node:fs';
import * as path from 'node:path';
import { jsonResponse as respond, createApiEvent } from '@boiled/shared';
import get from 'lodash/get';

// formatDate(new Date()) en un comentario no cuenta.
export function formatDate(date: Date): string {
  return date.toISOString();
}

export const parseDate = (text: string): Date => new Date(text);

const interna = function () {
  function formatDate() {
    return 'anidada';
  }
  return formatDate();
};

const noEsFuncion = 42;
const texto = "formatDate() en una cadena tampoco";

export async function cargar(): Promise<unknown> {
  const extra = await import('lodash/merge');
  console.log(path.join('a', 'b'), fs.existsSync('x'), get({}, 'a'));
  logger.info(respond(200, createApiEvent()));
  return [extra, interna(), noEsFuncion, texto, parseDate('2020')];
}

export class Reloj {}
export interface Opciones { zona: string }
export type Formato = 'corto' | 'largo';
export { interna as publica };
export { jsonResponse } from '@boiled/shared';
export default cargar;
`;

let repo: TempMonorepo;
beforeEach(() => {
  repo = createTempMonorepo({
    lambdas: ['order-list', 'user-create', 'user-delete'],
    web: true,
    files: { 'packages/shared/src/util.ts': UTIL },
  });
});
afterEach(() => repo.cleanup());

const run = (...argv: string[]) => runCommand(argv, { cwd: repo.root });
const find = async (...argv: string[]): Promise<Match[]> => (await run('find', ...argv, '--json')).json<Match[]>();
const at = (matches: readonly Match[]): string[] => matches.map((m) => `${m.file}:${m.line}:${m.column}`);

describe('find function', () => {
  it('encuentra el handler (función flecha en una constante) de cada lambda', async () => {
    const res = await run('find', 'function', 'handler');
    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(res.stdout).toContain('lambdas/user-create/index.ts:5:14: export const handler = async (');
    expect(res.stdout).toContain('3 coincidencias en 3 archivos.');
    expect(res.stdout).not.toContain('index.test.ts');
  });

  it('encuentra declaraciones, también anidadas, e ignora comentarios y cadenas', async () => {
    const matches = await find('function', 'formatDate');
    expect(at(matches)).toEqual(['packages/shared/src/util.ts:7:17', 'packages/shared/src/util.ts:14:12']);
    expect(matches[0]?.text).toBe('export function formatDate(date: Date): string {');
  });

  it('encuentra constantes con function () {} pero no otras constantes', async () => {
    expect(at(await find('function', 'interna'))).toEqual(['packages/shared/src/util.ts:13:7']);
    expect(await find('function', 'noEsFuncion')).toEqual([]);
    expect(await find('function', 'jsonResponse')).toEqual([
      {
        file: 'packages/shared/src/index.ts',
        line: 1,
        column: 17,
        text: 'export function jsonResponse(statusCode: number, body: unknown) {',
      },
    ]);
  });

  it('el nombre es exacto, no un prefijo', async () => {
    expect(await find('function', 'format')).toEqual([]);
    expect(await find('function', 'handle')).toEqual([]);
  });

  it('encuentra el handler envuelto (withLogging(async …)), que es lo que genera new lambda', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        "import { withErrorHandling, withLogging } from '@boiled/shared';",
        '',
        'export const handler = withErrorHandling(',
        '  withLogging((async () => ({ statusCode: 200, body: "" })) as never),',
        ');',
        'export const noFuncion = crear(1, "dos");',
        '',
      ].join('\n'),
    );
    expect(at(await find('function', 'handler', '--filter', 'order-list'))).toEqual(['lambdas/order-list/index.ts:3:14']);
    expect(await find('function', 'noFuncion', '--filter', 'order-list')).toEqual([]);

    // Y con una lambda creada por el propio CLI.
    expect((await run('new', 'lambda', 'pagos', '--write')).code).toBe(0);
    expect(repo.read('lambdas/pagos/index.ts')).toMatch(/export const handler = \w+\(/);
    expect((await find('function', 'handler', '--filter', 'pagos')).map((m) => m.file)).toEqual(['lambdas/pagos/index.ts']);
  });

  it('encuentra métodos de clase y de objeto, y propiedades con una función', async () => {
    repo.write(
      'packages/shared/src/servicio.ts',
      [
        'export class Servicio {',
        '  guardar(): void {}',
        '  cargar = async () => 1;',
        '  total = 3;',
        '}',
        'export const rutas = {',
        '  guardar() {},',
        '  cargar: () => 2,',
        '  total: 4,',
        '};',
        '',
      ].join('\n'),
    );
    const en = (matches: readonly Match[]) => at(matches).filter((item) => item.includes('servicio.ts'));
    expect(en(await find('function', 'guardar'))).toEqual([
      'packages/shared/src/servicio.ts:2:3',
      'packages/shared/src/servicio.ts:7:3',
    ]);
    expect(en(await find('function', 'cargar'))).toEqual([
      'packages/shared/src/servicio.ts:3:3',
      'packages/shared/src/servicio.ts:8:3',
    ]);
    expect(en(await find('function', 'total'))).toEqual([]);
  });

  it('encuentra componentes de React en archivos .tsx', async () => {
    const matches = await find('function', 'Hello', '--target', 'webs');
    expect(matches.map((m) => m.file)).toEqual(['webs/admin/src/components/Hello/Hello.tsx']);
  });
});

describe('find import', () => {
  it('por módulo: lista cada import de ese módulo', async () => {
    const res = await run('find', 'import', '@boiled/shared', '--target', 'handlers');
    expect(res.stdout).toContain("lambdas/order-list/index.ts:2:1: import { jsonResponse } from '@boiled/shared';");
    expect(res.stdout).toContain('3 coincidencias en 3 archivos.');
  });

  it('por símbolo: sirve el nombre original y el alias', async () => {
    const handlers = await find('import', 'jsonResponse', '--target', 'handlers');
    expect(at(handlers)).toEqual([
      'lambdas/order-list/index.ts:2:1',
      'lambdas/user-create/index.ts:2:1',
      'lambdas/user-delete/index.ts:2:1',
    ]);
    expect(at(await find('import', 'respond'))).toEqual(['packages/shared/src/util.ts:3:1']);
    // La línea 34 es `export { jsonResponse } from '@boiled/shared'`: reexportar también es importar.
    expect(at(await find('import', 'jsonResponse', '--filter', 'util.ts'))).toEqual([
      'packages/shared/src/util.ts:3:1',
      'packages/shared/src/util.ts:34:1',
    ]);
  });

  it('cuenta reexportaciones, import() con plantilla y require()', async () => {
    repo.write(
      'lambdas/order-list/extra.ts',
      [
        "import { jsonResponse as jr } from '@boiled/shared';",
        "import * as shared from '@boiled/shared';",
        "export { withLogging } from '@boiled/shared';",
        "export * from '@boiled/shared';",
        "export * as todo from '@boiled/shared/testing';",
        'const lazy = () => import(`@boiled/shared`);',
        "const req = () => require('@boiled/shared');",
        "import viejo = require('@boiled/shared');",
        "// export * from '@boiled/shared'; en un comentario no cuenta",
        "const otro = () => require('otro-modulo');",
        'export { jr, shared, lazy, req, viejo, otro };',
        '',
      ].join('\n'),
    );
    expect(at(await find('import', '@boiled/shared', '--filter', 'extra.ts'))).toEqual([
      'lambdas/order-list/extra.ts:1:1',
      'lambdas/order-list/extra.ts:2:1',
      'lambdas/order-list/extra.ts:3:1',
      'lambdas/order-list/extra.ts:4:1',
      'lambdas/order-list/extra.ts:5:1',
      'lambdas/order-list/extra.ts:6:20',
      'lambdas/order-list/extra.ts:7:19',
      'lambdas/order-list/extra.ts:8:1',
    ]);
    // Un barril (solo `export … from`) ya no es invisible.
    repo.write('packages/shared/src/barril.ts', "export * from './util.ts';\nexport { formatDate as fecha } from './util.ts';\n");
    expect(at(await find('import', './util.ts', '--filter', 'barril.ts'))).toEqual([
      'packages/shared/src/barril.ts:1:1',
      'packages/shared/src/barril.ts:2:1',
    ]);
    expect(at(await find('import', 'formatDate', '--filter', 'barril.ts'))).toEqual(['packages/shared/src/barril.ts:2:1']);
  });

  it('encuentra imports por defecto, de espacio de nombres y solo de tipos', async () => {
    expect(at(await find('import', 'fs', '--filter', 'util.ts'))).toEqual(['packages/shared/src/util.ts:1:1']);
    expect(at(await find('import', 'path', '--filter', 'util.ts'))).toEqual(['packages/shared/src/util.ts:2:1']);
    expect(await find('import', 'APIGatewayProxyEvent', '--target', 'handlers')).toHaveLength(3);
    expect(await find('import', 'aws-lambda', '--target', 'handlers')).toHaveLength(3);
  });

  it('un módulo incluye sus subrutas y los import() dinámicos', async () => {
    expect(at(await find('import', 'lodash'))).toEqual([
      'packages/shared/src/util.ts:4:1',
      'packages/shared/src/util.ts:24:23',
    ]);
    expect(at(await find('import', 'lodash/get'))).toEqual(['packages/shared/src/util.ts:4:1']);
    // "node:f" no es un módulo: los prefijos sueltos no valen.
    expect(await find('import', 'node:f')).toEqual([]);
  });

  it('encuentra imports relativos tal y como están escritos', async () => {
    const matches = await find('import', './index.ts', '--target', 'tests');
    expect(matches).toHaveLength(3);
    expect(matches[0]?.text).toBe("import { handler } from './index.ts';");
  });
});

describe('find call', () => {
  it('encuentra las llamadas y no los imports ni las declaraciones', async () => {
    const res = await run('find', 'call', 'jsonResponse');
    expect(res.stdout).toContain(
      "lambdas/user-delete/index.ts:8:10:   return jsonResponse(200, { lambda: 'user-delete', path: event.path });",
    );
    expect(res.stdout).toContain('3 coincidencias en 3 archivos.');
  });

  it('encuentra llamadas a métodos: objeto.fn()', async () => {
    expect(at(await find('call', 'toISOString'))).toEqual(['packages/shared/src/util.ts:8:15']);
    expect(at(await find('call', 'join'))).toEqual(['packages/shared/src/util.ts:25:20']);
  });

  it('con punto busca la expresión exacta', async () => {
    expect(at(await find('call', 'console.log'))).toEqual(['packages/shared/src/util.ts:25:11']);
    expect(await find('call', 'logger.log')).toEqual([]);
    expect(at(await find('call', 'logger.info'))).toEqual(['packages/shared/src/util.ts:26:10']);
  });

  it('ignora comentarios, cadenas y la propia declaración', async () => {
    expect(at(await find('call', 'formatDate'))).toEqual(['packages/shared/src/util.ts:17:10']);
  });

  it('varias llamadas en una misma línea son varias coincidencias', async () => {
    repo.write('lambdas/order-list/suma.ts', 'export const total = suma(suma(1, 2), suma(3, 4));\n');
    expect(at(await find('call', 'suma'))).toEqual([
      'lambdas/order-list/suma.ts:1:22',
      'lambdas/order-list/suma.ts:1:27',
      'lambdas/order-list/suma.ts:1:39',
    ]);
  });
});

describe('find export', () => {
  it('encuentra el export handler de cada lambda', async () => {
    const res = await run('find', 'export', 'handler');
    expect(res.stdout).toContain('lambdas/order-list/index.ts:5:14: export const handler = async (');
    expect(res.stdout).toContain('3 coincidencias en 3 archivos.');
  });

  it('encuentra funciones, clases, interfaces y tipos exportados', async () => {
    expect(at(await find('export', 'formatDate'))).toEqual(['packages/shared/src/util.ts:7:17']);
    expect(at(await find('export', 'Reloj'))).toEqual(['packages/shared/src/util.ts:30:14']);
    expect(at(await find('export', 'Opciones'))).toEqual(['packages/shared/src/util.ts:31:18']);
    expect(at(await find('export', 'Formato'))).toEqual(['packages/shared/src/util.ts:32:13']);
  });

  it('en export { a as b } manda el nombre público', async () => {
    expect(at(await find('export', 'publica'))).toEqual(['packages/shared/src/util.ts:33:21']);
    expect(await find('export', 'interna')).toEqual([]);
  });

  it('incluye los reexports y distingue lo que no se exporta', async () => {
    expect(at(await find('export', 'jsonResponse'))).toEqual([
      'packages/shared/src/index.ts:1:17',
      'packages/shared/src/util.ts:34:10',
    ]);
    expect(await find('export', 'noEsFuncion')).toEqual([]);
  });

  it('"default" encuentra los export default', async () => {
    const matches = await find('export', 'default', '--filter', 'packages/shared');
    expect(at(matches)).toEqual(['packages/shared/src/util.ts:35:1']);
    repo.write('lambdas/order-list/extra.ts', 'export default function saludar() {}\n');
    expect(at(await find('export', 'default', '--target', 'lambdas'))).toEqual(['lambdas/order-list/extra.ts:1:25']);
    expect(at(await find('export', 'saludar'))).toEqual(['lambdas/order-list/extra.ts:1:25']);
  });
});

describe('opciones comunes de las búsquedas por AST', () => {
  it('--filter acota los archivos', async () => {
    const matches = await find('function', 'handler', '--filter', 'user-*');
    expect(matches.map((m) => m.file)).toEqual(['lambdas/user-create/index.ts', 'lambdas/user-delete/index.ts']);
  });

  it('--count agrupa por lambda, web o paquete', async () => {
    const res = await run('find', 'call', 'handler', '--count');
    expect(res.stdout).toMatch(/^UNIDAD\s+COINCIDENCIAS\s+ARCHIVOS$/m);
    expect(res.stdout).toMatch(/^lambdas\/order-list\s+1\s+1$/m);
    expect(res.stdout).toContain('3 coincidencias en 3 archivos.');

    const json = (await run('find', 'import', '@boiled/shared', '--count', '--json')).json<UnitCount[]>();
    expect(json).toEqual([
      { unit: 'lambdas/order-list', matches: 2, files: 2 },
      { unit: 'lambdas/user-create', matches: 2, files: 2 },
      { unit: 'lambdas/user-delete', matches: 2, files: 2 },
      // util.ts: el import de la línea 3 y la reexportación de la línea 34.
      { unit: 'packages/shared', matches: 2, files: 1 },
    ]);
  });

  it('--context añade las líneas vecinas', async () => {
    const res = await run('find', 'call', 'toISOString', '--context', '1');
    expect(res.stdout).toContain(
      [
        'packages/shared/src/util.ts-7- export function formatDate(date: Date): string {',
        'packages/shared/src/util.ts:8:15:   return date.toISOString();',
        'packages/shared/src/util.ts-9- }',
      ].join('\n'),
    );
  });

  it('respeta node_modules y la lista exclude de la configuración', async () => {
    repo.write('lambdas/user-create/node_modules/dep/index.ts', 'export const handler = () => 1;\n');
    expect(await find('function', 'handler')).toHaveLength(3);
    repo.write('boiled.config.json', JSON.stringify({ exclude: ['lambdas/user-*/**'] }));
    expect((await find('function', 'handler')).map((m) => m.file)).toEqual(['lambdas/order-list/index.ts']);
  });

  it('da la misma línea y columna en archivos CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['pagos'], eol: '\r\n' });
    expect(await find('call', 'jsonResponse')).toEqual([
      {
        file: 'lambdas/pagos/index.ts',
        line: 8,
        column: 10,
        text: "  return jsonResponse(200, { lambda: 'pagos', path: event.path });",
      },
    ]);
  });

  it('un archivo con errores de sintaxis no rompe la búsqueda', async () => {
    repo.write('lambdas/order-list/roto.ts', 'export const handler = ( => {{{\n');
    const res = await run('find', 'call', 'jsonResponse');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('3 coincidencias en 3 archivos.');
  });

  it('sin resultados sale con 0 y lo explica', async () => {
    const res = await run('find', 'function', 'noExiste');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('No se encontró la función "noExiste"');
    expect(res.stdout).toContain('0 coincidencias en 0 archivos.');
  });

  it('no modifica ningún archivo', async () => {
    const before = repo.read('packages/shared/src/util.ts');
    await run('find', 'export', 'formatDate', '--write');
    expect(repo.read('packages/shared/src/util.ts')).toBe(before);
  });
});

describe('búsquedas por AST: entradas inválidas', () => {
  it('exige el nombre', async () => {
    for (const kind of ['function', 'import', 'call', 'export']) {
      const res = await run('find', kind);
      expect(res.code, kind).toBe(2);
      expect(res.stderr, kind).toContain('Falta el argumento');
    }
  });

  it('rechaza nombres vacíos o con espacios y sugiere find text', async () => {
    expect((await run('find', 'function', '  ')).code).toBe(2);
    const res = await run('find', 'call', 'foo bar');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('find text');
  });

  it('valida --target y --context', async () => {
    expect((await run('find', 'call', 'x', '--target', 'nada')).code).toBe(2);
    expect((await run('find', 'call', 'x', '--context', 'mucho')).code).toBe(2);
  });
});

describe('búsquedas por AST con 200 lambdas', () => {
  it('encuentra los 200 handlers en poco tiempo', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: 200 });
    const started = performance.now();
    const res = await run('find', 'function', 'handler', '--count');
    const elapsed = performance.now() - started;
    expect(res.stdout).toContain('200 coincidencias en 200 archivos.');
    expect(elapsed).toBeLessThan(15_000);
  }, 60_000);
});

describe('regresiones de las búsquedas por AST', () => {
  it('find export encuentra los nombres de una desestructuración', async () => {
    repo.write(
      'lambdas/order-list/extra.ts',
      [
        'export const { alpha, beta: renombrada, ...resto } = { alpha: 1, beta: 2, gamma: 3 };',
        'export const [primero, , { dentro }] = [1, 2, { dentro: 3 }];',
        'const { oculta } = { oculta: 1 };',
        'export const usa = oculta;',
        '',
      ].join('\n'),
    );
    const en = async (name: string) => at(await find('export', name, '--filter', 'extra.ts'));
    expect(await en('alpha')).toEqual(['lambdas/order-list/extra.ts:1:16']);
    expect(await en('renombrada')).toEqual(['lambdas/order-list/extra.ts:1:29']);
    expect(await en('resto')).toEqual(['lambdas/order-list/extra.ts:1:44']);
    expect(await en('primero')).toEqual(['lambdas/order-list/extra.ts:2:15']);
    expect(await en('dentro')).toEqual(['lambdas/order-list/extra.ts:2:28']);
    // `beta` es la propiedad de origen, no el nombre exportado; `oculta` no se exporta.
    expect(await en('beta')).toEqual([]);
    expect(await en('oculta')).toEqual([]);
  });

  it('el BOM no desplaza la columna de la primera línea', async () => {
    const original = repo.read('lambdas/user-create/index.ts');
    repo.write('lambdas/user-create/index.ts', `﻿${original}`);
    const matches = await find('import', 'aws-lambda', '--filter', 'user-create', '--target', 'handlers');
    expect(matches).toEqual([{ file: 'lambdas/user-create/index.ts', line: 1, column: 1, text: original.split('\n')[0] }]);
  });
});

describe('find por estructura: --target package-json', () => {
  it('se rechaza: en un package.json no hay código que analizar', async () => {
    const res = await runCommand(['find', 'function', 'handler', '--target', 'package-json'], { cwd: repo.root });
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--target "package-json" no es válido');
    expect(res.stderr).not.toContain('package-json.');
  });
});
