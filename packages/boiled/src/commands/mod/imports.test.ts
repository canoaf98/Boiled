import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', ...argv], { cwd: repo.root });
const handlerOf = (name: string) => repo.read(`lambdas/${name}/index.ts`);
const setHandler = (name: string, lines: string[]) => repo.write(`lambdas/${name}/index.ts`, [...lines, ''].join('\n'));

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

describe('mod add-import', () => {
  const add = (...argv: string[]) => run('add-import', ...argv);

  it('por defecto solo simula y muestra el diff', async () => {
    const before = handlerOf('user-create');
    const res = await add('--module', '@boiled/shared', '--named', 'withLogging');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('~ modificar lambdas/user-create/index.ts');
    expect(res.stdout).toContain(`-import { jsonResponse } from '@boiled/shared';`);
    expect(res.stdout).toContain(`+import { jsonResponse, withLogging } from '@boiled/shared';`);
    expect(res.stdout).toContain('3 modificados');
    expect(res.stdout).toContain('dry-run');
    expect(handlerOf('user-create')).toBe(before);
  });

  it('fusiona en el import existente y solo cambia esa línea', async () => {
    const before = handlerOf('user-create');
    await add('--module', '@boiled/shared', '--named', 'withLogging,errorResponse', '--write');
    expect(handlerOf('user-create')).toBe(
      before.replace('{ jsonResponse }', '{ jsonResponse, withLogging, errorResponse }'),
    );
  });

  it('es idempotente y no duplica lo que ya está importado', async () => {
    await add('--module', '@boiled/shared', '--named', 'withLogging', '--named', 'jsonResponse', '--write');
    const again = await add('--module', '@boiled/shared', '--named', 'jsonResponse,withLogging', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(handlerOf('user-create').match(/withLogging/g)).toHaveLength(1);
  });

  it('crea un import nuevo debajo de los existentes si el módulo no estaba', async () => {
    await add('--module', 'node:crypto', '--named', 'randomUUID', '--write');
    expect(handlerOf('user-create')).toContain(
      `import { jsonResponse } from '@boiled/shared';\nimport { randomUUID } from 'node:crypto';\n`,
    );
  });

  it('en un archivo sin imports lo pone arriba y copia las comillas dobles del archivo', async () => {
    setHandler('order-list', ['export const handler = async () => 1;']);
    setHandler('user-create', [`import { a } from "./a.ts";`, 'export const handler = async () => a;']);
    await add('--module', 'node:path', '--default', 'path', '--write');

    expect(handlerOf('order-list')).toBe(`import path from 'node:path';\n\nexport const handler = async () => 1;\n`);
    expect(handlerOf('user-create')).toContain(`import { a } from "./a.ts";\nimport path from "node:path";\n`);
  });

  it('en un archivo sin imports respeta el shebang y la cabecera de comentarios', async () => {
    setHandler('order-list', ['#!/usr/bin/env node', '// Licencia MIT', '', '/** Doc. */', 'export const handler = async () => 1;']);
    await add('--module', 'node:path', '--default', 'path', '--filter', 'order-*', '--write');
    expect(handlerOf('order-list')).toBe(
      [
        '#!/usr/bin/env node',
        '// Licencia MIT',
        '',
        `import path from 'node:path';`,
        '',
        '/** Doc. */',
        'export const handler = async () => 1;',
        '',
      ].join('\n'),
    );
  });

  it('no pasa por encima de // @ts-nocheck ni de otros pragmas de archivo, aunque no les siga una línea en blanco', async () => {
    setHandler('order-list', [
      '// @ts-nocheck',
      '// Archivo heredado: sin comprobar tipos por ahora.',
      'export const handler = async (event) => ({ statusCode: 200, body: event.path });',
    ]);
    setHandler('user-create', ['/* eslint-disable no-console */', '/** Doc del handler. */', 'export const handler = async () => 1;']);
    // Un comentario normal pegado al código sigue siendo del código, no del archivo.
    setHandler('user-delete', ['// eslint-disable-next-line no-console', 'export const handler = async () => 1;']);
    const res = await add('--module', '@boiled/shared', '--named', 'jsonResponse', '--write');
    expect(res.code).toBe(0);

    expect(handlerOf('order-list')).toBe(
      [
        '// @ts-nocheck',
        '// Archivo heredado: sin comprobar tipos por ahora.',
        '',
        `import { jsonResponse } from '@boiled/shared';`,
        '',
        'export const handler = async (event) => ({ statusCode: 200, body: event.path });',
        '',
      ].join('\n'),
    );
    expect(handlerOf('user-create')).toBe(
      [
        '/* eslint-disable no-console */',
        '',
        `import { jsonResponse } from '@boiled/shared';`,
        '',
        '/** Doc del handler. */',
        'export const handler = async () => 1;',
        '',
      ].join('\n'),
    );
    expect(handlerOf('user-delete')).toBe(
      [
        `import { jsonResponse } from '@boiled/shared';`,
        '',
        '// eslint-disable-next-line no-console',
        'export const handler = async () => 1;',
        '',
      ].join('\n'),
    );
    expect((await add('--module', '@boiled/shared', '--named', 'jsonResponse', '--write')).stdout).toContain('Sin cambios');
  });

  it('pone el import después de las directivas ("use client", \'use strict\')', async () => {
    repo.write('webs/store/package.json', '{ "name": "@boiled/web-store", "private": true }\n');
    repo.write('webs/store/src/components/Btn/Btn.tsx', '"use client";\n\nexport function Btn() {\n  return null;\n}\n');
    repo.write(
      'lambdas/order-list/index.ts',
      [
        '#!/usr/bin/env node',
        '// @ts-check',
        '/*',
        ' * Licencia MIT',
        ' */',
        "'use strict'; // modo estricto",
        "'use asm';",
        'export const handler = async () => 1;',
        '',
      ].join('\r\n'),
    );
    const res = await add('--module', '@boiled/shared', '--named', 'jsonResponse', '--target', 'sources', '--filter', 'order-list', '--filter', '**/Btn.tsx', '--write');
    expect(res.code).toBe(0);

    expect(repo.read('webs/store/src/components/Btn/Btn.tsx')).toBe(
      `"use client";\n\nimport { jsonResponse } from '@boiled/shared';\n\nexport function Btn() {\n  return null;\n}\n`,
    );
    expect(handlerOf('order-list')).toBe(
      [
        '#!/usr/bin/env node',
        '// @ts-check',
        '/*',
        ' * Licencia MIT',
        ' */',
        "'use strict'; // modo estricto",
        "'use asm';",
        '',
        `import { jsonResponse } from '@boiled/shared';`,
        '',
        'export const handler = async () => 1;',
        '',
      ].join('\r\n'),
    );
  });

  it('--default y --named acaban en un único import', async () => {
    await add('--module', 'react', '--default', 'React', '--named', 'useState', '--write');
    expect(handlerOf('user-create')).toContain(`import React, { useState } from 'react';`);

    const again = await add('--module', 'react', '--default', 'React', '--named', 'useState', '--write');
    expect(again.stdout).toContain('Sin cambios');
  });

  it('--default completa un import con nombre que ya existía', async () => {
    setHandler('order-list', [`import { useState } from 'react';`, 'export const handler = async () => useState;']);
    await add('--module', 'react', '--default', 'React', '--filter', 'order-*', '--write');
    expect(handlerOf('order-list')).toContain(`import React, { useState } from 'react';`);
  });

  it('--type-only fusiona con el "import type" existente', async () => {
    await add('--module', 'aws-lambda', '--named', 'Context', '--type-only', '--write');
    expect(handlerOf('user-create')).toContain(
      `import type { APIGatewayProxyEvent, APIGatewayProxyResult, Context } from 'aws-lambda';`,
    );
  });

  it('--type-only crea un "import type" aparte si solo había import de valor', async () => {
    await add('--module', '@boiled/shared', '--named', 'Logger', '--type-only', '--write');
    const text = handlerOf('user-create');
    expect(text).toContain(`import { jsonResponse } from '@boiled/shared';`);
    expect(text).toContain(`import type { Logger } from '@boiled/shared';`);

    // Pedir como tipo algo que ya se importa como valor no cambia nada.
    const res = await add('--module', '@boiled/shared', '--named', 'jsonResponse', '--type-only', '--write');
    expect(res.stdout).toContain('Sin cambios');
  });

  it('pedir como valor algo importado solo como tipo lo convierte en import de valor', async () => {
    await add('--module', 'aws-lambda', '--named', 'APIGatewayProxyEvent', '--write');
    const text = handlerOf('user-create');
    expect(text).toContain(`import type { APIGatewayProxyResult } from 'aws-lambda';`);
    expect(text).toContain(`import { APIGatewayProxyEvent } from 'aws-lambda';`);
    expect(text.match(/APIGatewayProxyEvent\b/g)).toHaveLength(2); // import + uso
  });

  it('respeta un import en varias líneas', async () => {
    setHandler('order-list', [
      'import {',
      '  jsonResponse,',
      '  errorResponse,',
      `} from '@boiled/shared';`,
      'export const handler = async () => [jsonResponse, errorResponse];',
    ]);
    await add('--module', '@boiled/shared', '--named', 'withLogging', '--filter', 'order-*', '--write');
    expect(handlerOf('order-list')).toContain(
      `import {\n  jsonResponse,\n  errorResponse,\n  withLogging,\n} from '@boiled/shared';`,
    );
  });

  it('admite alias con "a as b" y "a:b"', async () => {
    await add('--module', '@boiled/shared', '--named', 'withLogging as log', '--named', 'errorResponse:fail', '--write');
    expect(handlerOf('user-create')).toContain(
      `import { jsonResponse, withLogging as log, errorResponse as fail } from '@boiled/shared';`,
    );
  });

  it('sin --named ni --default añade un import solo por efectos', async () => {
    await add('--module', './setup.ts', '--write');
    expect(handlerOf('user-create')).toContain(`import './setup.ts';`);
    expect((await add('--module', './setup.ts', '--write')).stdout).toContain('Sin cambios');
  });

  it('omite con aviso el archivo donde el nombre ya está ocupado', async () => {
    setHandler('order-list', ['const withLogging = 1;', 'export const handler = async () => withLogging;']);
    const before = handlerOf('order-list');
    const res = await add('--module', '@boiled/shared', '--named', 'errorResponse,withLogging', '--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toContain('lambdas/order-list/index.ts: el nombre "withLogging" ya existe');
    expect(handlerOf('order-list')).toBe(before); // ni siquiera se añade errorResponse
    expect(res.stdout).toContain('2 modificados');
  });

  it('--target tests actúa sobre las pruebas y --filter acota', async () => {
    await add('--module', 'vitest', '--named', 'vi', '--target', 'tests', '--filter', 'user-*', '--write');
    expect(repo.read('lambdas/user-create/index.test.ts')).toContain(
      `import { describe, expect, it, vi } from 'vitest';`,
    );
    expect(repo.read('lambdas/order-list/index.test.ts')).not.toContain('vi }');
    expect(handlerOf('user-create')).not.toContain('vitest');
  });

  it('--json describe el plan', async () => {
    const res = await add('--module', '@boiled/shared', '--named', 'withLogging', '--json');
    const data = res.json<{ dryRun: boolean; summary: { modify: number } }>();
    expect(data.dryRun).toBe(true);
    expect(data.summary.modify).toBe(3);
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], eol: '\r\n' });
    await add('--module', '@boiled/shared', '--named', 'withLogging', '--write');
    await add('--module', 'node:path', '--default', 'path', '--write');
    const text = handlerOf('uno');
    expect(text).toContain(`import { jsonResponse, withLogging } from '@boiled/shared';\r\n`);
    expect(text).toContain(`import path from 'node:path';\r\n`);
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it.each([
    [['--named', 'x']],
    [['--module', 'm', '--type-only']],
    [['--module', 'm', '--named', 'no-vale']],
    [['--module', 'm', '--default', 'class']],
    [['--module', `m'; borrar()`, '--named', 'x']],
    [['--module', 'm', '--named', 'x', '--target', 'nada']],
  ])('rechaza argumentos inválidos %j', async (argv) => {
    const res = await add(...argv, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
  });
});

describe('mod remove-import', () => {
  const remove = (...argv: string[]) => run('remove-import', ...argv);

  // Regresión (prueba de humo con 150 lambdas): add-import + remove-import se comía la
  // línea en blanco tras los imports, y "event.path" contaba como uso del import "path".
  it('añadir y quitar un import deja el archivo idéntico, sin avisos falsos', async () => {
    const before = handlerOf('user-create');
    expect(before).toMatch(/from '@boiled\/shared';\n\n/);
    expect(before).toContain('event.path');

    await run('add-import', '--module', 'node:path', '--default', 'path', '--write');
    const res = await remove('--module', 'node:path', '--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(handlerOf('user-create')).toBe(before);
  });

  it('el aviso de uso huérfano solo cuenta referencias reales', async () => {
    setHandler('user-create', [
      `import path from 'node:path';`,
      `import os from 'node:os';`,
      '',
      'export const handler = async (event: { path: string }) => {',
      '  const { path: ruta } = event;',
      '  return { path: ruta, tmp: os.tmpdir(), other: event.path };',
      '};',
    ]);
    const unused = await remove('--module', 'node:path', '--write');
    expect(unused.stderr).toBe('');

    const used = await remove('--module', 'node:os', '--write');
    expect(used.stderr).toContain('"os" se sigue usando');
    expect(handlerOf('user-create').startsWith('\nexport const handler')).toBe(true);
  });

  it('por defecto solo simula', async () => {
    const before = handlerOf('user-create');
    const res = await remove('--module', 'aws-lambda');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`-import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';`);
    expect(res.stdout).toContain('dry-run');
    expect(handlerOf('user-create')).toBe(before);
  });

  it('sin --named quita el import completo, avisa de los usos huérfanos y es idempotente', async () => {
    const before = handlerOf('user-create');
    const res = await remove('--module', 'aws-lambda', '--write');
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('lambdas/user-create/index.ts: "APIGatewayProxyEvent", "APIGatewayProxyResult" se sigue usando');
    expect(handlerOf('user-create')).toBe(
      before.replace(`import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';\n`, ''),
    );

    const again = await remove('--module', 'aws-lambda', '--write');
    expect(again.stdout).toContain('Sin cambios');
    expect(again.stderr).toBe('');
  });

  it('con --named quita solo ese nombre y conserva el resto', async () => {
    setHandler('order-list', [
      `import { jsonResponse, errorResponse } from '@boiled/shared';`,
      'export const handler = async () => jsonResponse(200, {});',
    ]);
    const res = await remove('--module', '@boiled/shared', '--named', 'errorResponse', '--filter', 'order-*', '--write');
    expect(res.stderr).toBe(''); // errorResponse no se usaba: sin avisos
    expect(handlerOf('order-list')).toBe(
      `import { jsonResponse } from '@boiled/shared';\nexport const handler = async () => jsonResponse(200, {});\n`,
    );
  });

  it('borra el import si se queda vacío, pero conserva el import por defecto', async () => {
    setHandler('order-list', [
      '// cabecera',
      `import { a } from './a.ts';`,
      `import React, { useState } from 'react';`,
      'export const handler = async () => React;',
    ]);
    await remove('--module', './a.ts', '--named', 'a', '--filter', 'order-*', '--write');
    await remove('--module', 'react', '--named', 'useState', '--filter', 'order-*', '--write');
    expect(handlerOf('order-list')).toBe(
      `// cabecera\nimport React from 'react';\nexport const handler = async () => React;\n`,
    );
  });

  it('entiende alias y nombres en varios imports del mismo módulo', async () => {
    setHandler('order-list', [
      `import { a as b } from 'm';`,
      `import type { T } from 'm';`,
      `import { c } from 'm';`,
      'export const handler = async () => c;',
    ]);
    await remove('--module', 'm', '--named', 'b,T', '--filter', 'order-*', '--write');
    expect(handlerOf('order-list')).toBe(`import { c } from 'm';\nexport const handler = async () => c;\n`);
  });

  it('no toca otros módulos ni los archivos fuera de --filter', async () => {
    await remove('--module', '@boiled/shared', '--filter', 'user-create', '--write');
    expect(handlerOf('user-create')).not.toContain('@boiled/shared');
    expect(handlerOf('user-create')).toContain(`from 'aws-lambda';`);
    expect(handlerOf('user-delete')).toContain('@boiled/shared');
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], eol: '\r\n' });
    await remove('--module', 'aws-lambda', '--named', 'APIGatewayProxyResult', '--write');
    const text = handlerOf('uno');
    expect(text).toContain(`import type { APIGatewayProxyEvent } from 'aws-lambda';\r\n`);
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it.each([[['--named', 'x']], [['--module', 'm', '--named', 'a-b']], [['--module', 'm', '--named', ',']], [['--module', '']]])(
    'rechaza argumentos inválidos %j',
    async (argv) => {
      const res = await remove(...argv, '--write');
      expect(res.code).toBe(2);
      expect(res.stderr).toContain('Error:');
    },
  );
});

describe('mod replace-import', () => {
  const replace = (...argv: string[]) => run('replace-import', ...argv);

  const HANDLER = [
    `import Def, { jsonResponse, errorResponse as err } from '@boiled/shared';`,
    `export { withLogging, jsonResponse as jr } from '@boiled/shared';`,
    `export type { Extra, Otro } from '@boiled/shared';`,
    `declare module '@boiled/shared' { interface Extra { a: 1 } }`,
    `type T = typeof import('@boiled/shared');`,
    `type U = import('@boiled/shared').Extra;`,
    'export const handler = async () => [Def, jsonResponse, err, null as unknown as T | U];',
    '',
  ].join('\n');
  const TEST = [
    `import { expect, it, vi } from 'vitest';`,
    `import { jsonResponse } from '@boiled/shared';`,
    '',
    `vi.mock('@boiled/shared', async (orig) => ({ ...(await orig<typeof import('@boiled/shared')>()), jsonResponse: vi.fn() }));`,
    '',
    `it('usa el mock', () => { expect(jsonResponse).not.toHaveBeenCalled(); });`,
    '',
  ].join('\n');

  it('sin --named también reescribe typeof import("…") y declare module "…"', async () => {
    repo.write('lambdas/order-list/index.ts', HANDLER);
    repo.write('lambdas/order-list/index.test.ts', TEST);
    const res = await replace('--from', '@boiled/shared', '--to', '@acme/http', '--filter', 'order-list', '--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(handlerOf('order-list')).toBe(HANDLER.replaceAll('@boiled/shared', '@acme/http'));
    expect(repo.read('lambdas/order-list/index.test.ts')).toBe(TEST.replaceAll('@boiled/shared', '@acme/http'));
    expect((await replace('--from', '@boiled/shared', '--to', '@acme/http', '--filter', 'order-list', '--write')).stdout).toContain('Sin cambios');
  });

  it('con --named divide también los reexports y avisa del vi.mock del módulo antiguo', async () => {
    repo.write('lambdas/order-list/index.ts', HANDLER);
    repo.write('lambdas/order-list/index.test.ts', TEST);
    const args = ['--from', '@boiled/shared', '--to', '@acme/http', '--named', 'jsonResponse,Extra', '--filter', 'order-list', '--write'];
    const res = await replace(...args);

    expect(res.code).toBe(0);
    expect(handlerOf('order-list')).toBe(
      [
        `import Def, { errorResponse as err } from '@boiled/shared';`,
        `import { jsonResponse } from '@acme/http';`,
        `export { withLogging } from '@boiled/shared';`,
        `export { jsonResponse as jr } from '@acme/http';`,
        `export type { Otro } from '@boiled/shared';`,
        `export type { Extra } from '@acme/http';`,
        // Lo que nombra al módulo entero se queda: el resto de nombres sigue allí.
        `declare module '@boiled/shared' { interface Extra { a: 1 } }`,
        `type T = typeof import('@boiled/shared');`,
        `type U = import('@boiled/shared').Extra;`,
        'export const handler = async () => [Def, jsonResponse, err, null as unknown as T | U];',
        '',
      ].join('\n'),
    );
    expect(repo.read('lambdas/order-list/index.test.ts')).toContain(`import { jsonResponse } from '@acme/http';`);
    expect(res.stderr).toContain(
      'Aviso: lambdas/order-list/index.test.ts: línea 4: vi.mock("@boiled/shared") sigue apuntando al módulo antiguo',
    );
    expect(res.stderr).not.toContain('lambdas/order-list/index.ts:');

    const again = await replace(...args);
    expect(again.stdout).toContain('Sin cambios');
    expect(again.stderr).toBe('');
  });

  it('con --named reutiliza un reexport que ya apunta al módulo nuevo', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      `export { a, b, c } from "./viejo.ts";\nexport { z } from "./nuevo.ts";\nexport { d } from "./viejo.ts";\nexport const handler = 1;\n`,
    );
    await replace('--from', './viejo.ts', '--to', './nuevo.ts', '--named', 'b,d', '--filter', 'order-list', '--write');
    expect(handlerOf('order-list')).toBe(
      `export { a, c } from "./viejo.ts";\nexport { z, b } from "./nuevo.ts";\nexport { d } from "./nuevo.ts";\nexport const handler = 1;\n`,
    );
  });

  it('por defecto solo simula', async () => {
    const before = handlerOf('user-create');
    const res = await replace('--from', '@boiled/shared', '--to', '@acme/shared');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`+import { jsonResponse } from '@acme/shared';`);
    expect(res.stdout).toContain('6 modificados'); // 3 handlers + 3 pruebas
    expect(handlerOf('user-create')).toBe(before);
  });

  it('cambia el módulo conservando símbolos, en handlers y pruebas, y es idempotente', async () => {
    const before = handlerOf('user-create');
    await replace('--from', '@boiled/shared', '--to', '@acme/shared', '--write');
    expect(handlerOf('user-create')).toBe(before.replace(`'@boiled/shared'`, `'@acme/shared'`));
    expect(repo.read('lambdas/user-create/index.test.ts')).toContain(`import { createApiEvent } from '@acme/shared';`);

    const again = await replace('--from', '@boiled/shared', '--to', '@acme/shared', '--write');
    expect(again.stdout).toContain('Sin cambios');
  });

  it('solo coincide el módulo exacto y conserva las comillas', async () => {
    setHandler('order-list', [
      `import { a } from "./utils.ts";`,
      `import { b } from './utils.ts/otro';`,
      `export * from "./utils.ts";`,
      `export { c } from './utils.ts';`,
      `const texto = './utils.ts';`,
      'export const handler = async () => [a, b, texto, await import("./utils.ts"), require(\'./utils.ts\')];',
    ]);
    repo.write(
      'lambdas/order-list/index.test.ts',
      `import { vi } from 'vitest';\nvi.mock('./utils.ts');\nvi.mock('./otro.ts');\n`,
    );
    await replace('--from', './utils.ts', '--to', './helpers.ts', '--filter', 'order-*', '--write');

    expect(handlerOf('order-list')).toBe(
      [
        `import { a } from "./helpers.ts";`,
        `import { b } from './utils.ts/otro';`,
        `export * from "./helpers.ts";`,
        `export { c } from './helpers.ts';`,
        `const texto = './utils.ts';`,
        'export const handler = async () => [a, b, texto, await import("./helpers.ts"), require(\'./helpers.ts\')];',
        '',
      ].join('\n'),
    );
    expect(repo.read('lambdas/order-list/index.test.ts')).toContain(`vi.mock('./helpers.ts');\nvi.mock('./otro.ts');`);
  });

  it('--named muda solo esos nombres al módulo nuevo', async () => {
    setHandler('order-list', [
      `import { jsonResponse, errorResponse as fail } from '@boiled/shared';`,
      `import type { Logger } from '@boiled/shared';`,
      'export const handler = async () => [jsonResponse, fail];',
    ]);
    const args = ['--from', '@boiled/shared', '--to', '@boiled/http', '--named', 'errorResponse,Logger', '--target', 'handlers'];
    await replace(...args, '--write');

    expect(handlerOf('order-list')).toBe(
      [
        `import { jsonResponse } from '@boiled/shared';`,
        `import { errorResponse as fail } from '@boiled/http';`,
        `import type { Logger } from '@boiled/http';`,
        'export const handler = async () => [jsonResponse, fail];',
        '',
      ].join('\n'),
    );
    // Las lambdas que no importaban esos nombres no cambian.
    expect(handlerOf('user-create')).toContain(`import { jsonResponse } from '@boiled/shared';`);
    expect((await replace(...args, '--write')).stdout).toContain('Sin cambios');
  });

  it('--named fusiona con un import que ya existía del módulo nuevo', async () => {
    setHandler('order-list', [
      `import { jsonResponse } from '@boiled/shared';`,
      `import { ok } from '@boiled/http';`,
      'export const handler = async () => [jsonResponse, ok];',
    ]);
    await replace('--from', '@boiled/shared', '--to', '@boiled/http', '--named', 'jsonResponse', '--filter', 'order-*', '--write');
    expect(handlerOf('order-list')).toBe(
      `import { ok, jsonResponse } from '@boiled/http';\nexport const handler = async () => [jsonResponse, ok];\n`,
    );
  });

  it('--filter acota y --json describe el plan', async () => {
    const res = await replace('--from', '@boiled/shared', '--to', '@acme/shared', '--filter', 'user-*', '--json');
    const data = res.json<{ summary: { modify: number }; changes: { path: string }[] }>();
    expect(data.summary.modify).toBe(4);
    expect(data.changes.every((change) => change.path.startsWith('lambdas/user-'))).toBe(true);
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], eol: '\r\n' });
    await replace('--from', '@boiled/shared', '--to', '@acme/shared', '--write');
    const text = handlerOf('uno');
    expect(text).toContain(`import { jsonResponse } from '@acme/shared';\r\n`);
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it.each([
    [['--from', 'a']],
    [['--from', 'a', '--to', 'a']],
    [['--from', 'a', '--to', 'con espacio']],
    [['--from', 'a', '--to', 'b', '--named', '1x']],
  ])('rechaza argumentos inválidos %j', async (argv) => {
    const res = await replace(...argv, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
  });
});
