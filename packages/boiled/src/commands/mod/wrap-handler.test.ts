import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', 'wrap-handler', ...argv], { cwd: repo.root });
const wrap = (...argv: string[]) => run('--with', 'withLogging', '--from', '@boiled/shared', ...argv);

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

describe('mod wrap-handler', () => {
  it('por defecto solo simula y muestra el diff', async () => {
    const before = repo.read('lambdas/user-create/index.ts');
    const res = await wrap();

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('~ modificar lambdas/user-create/index.ts');
    expect(res.stdout).toContain(`+import { jsonResponse, withLogging } from '@boiled/shared';`);
    expect(res.stdout).toContain('+export const handler = withLogging(async (');
    expect(res.stdout).toContain('3 modificados');
    expect(res.stdout).toContain('dry-run');
    expect(repo.read('lambdas/user-create/index.ts')).toBe(before);
  });

  it('con --write envuelve la arrow function y fusiona el import, sin tocar el cuerpo', async () => {
    expect((await wrap('--write')).code).toBe(0);
    expect(repo.read('lambdas/user-create/index.ts')).toBe(
      [
        `import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';`,
        `import { jsonResponse, withLogging } from '@boiled/shared';`,
        '',
        '// Punto de entrada de la lambda "user-create".',
        'export const handler = withLogging(async (',
        '  event: APIGatewayProxyEvent,',
        '): Promise<APIGatewayProxyResult> => {',
        `  return jsonResponse(200, { lambda: 'user-create', path: event.path });`,
        '});',
        '',
      ].join('\n'),
    );
  });

  it('es idempotente: la segunda vez no cambia nada', async () => {
    await wrap('--write');
    const again = await wrap('--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
  });

  it('dos envoltorios distintos se apilan y cada uno se aplica una sola vez', async () => {
    await wrap('--write');
    await run('--with', 'withErrorHandling', '--from', '@boiled/shared', '--write');
    const text = repo.read('lambdas/user-create/index.ts');
    expect(text).toContain('export const handler = withErrorHandling(withLogging(async (');
    expect(text).toContain(`import { jsonResponse, withLogging, withErrorHandling } from '@boiled/shared';`);

    // withLogging ya está dentro de la cadena: no se repite.
    expect((await wrap('--write')).stdout).toContain('Sin cambios');
  });

  it('soporta "export async function handler" conservando el cuerpo y el JSDoc', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        '/** Lista pedidos. */',
        'export async function handler(event: { path: string }) {',
        '  // comentario que no se pierde',
        '  return { statusCode: 200, body: event.path };',
        '}',
        '',
      ].join('\n'),
    );
    await wrap('--filter', 'order-*', '--write');
    expect(repo.read('lambdas/order-list/index.ts')).toBe(
      [
        `import { withLogging } from '@boiled/shared';`,
        '',
        '/** Lista pedidos. */',
        'export const handler = withLogging(async function handler(event: { path: string }) {',
        '  // comentario que no se pierde',
        '  return { statusCode: 200, body: event.path };',
        '});',
        '',
      ].join('\n'),
    );
    expect((await wrap('--filter', 'order-*', '--write')).stdout).toContain('Sin cambios');
  });

  it('soporta "export const handler: Tipo = …" y conserva la anotación', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        `import type { Handler } from 'aws-lambda';`,
        '',
        'export const handler: Handler = async (event) => {',
        '  return event;',
        '};',
        '',
      ].join('\n'),
    );
    await wrap('--filter', 'order-*', '--write');
    const text = repo.read('lambdas/order-list/index.ts');
    expect(text).toContain('export const handler: Handler = withLogging(async (event) => {\n  return event;\n});');
    expect(text).toContain(`import type { Handler } from 'aws-lambda';\nimport { withLogging } from '@boiled/shared';`);
  });

  it('soporta "const handler = …; export { handler }" y function expressions', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      'const handler = async function () {\n  return 1;\n};\nexport { handler };\n',
    );
    await wrap('--filter', 'order-*', '--write');
    expect(repo.read('lambdas/order-list/index.ts')).toContain(
      'const handler = withLogging(async function () {\n  return 1;\n});',
    );
  });

  it('--filter acota las lambdas', async () => {
    const res = await wrap('--filter', 'user-*', '--write');
    expect(res.stdout).toContain('2 modificados');
    expect(repo.read('lambdas/order-list/index.ts')).not.toContain('withLogging');
    expect(repo.read('lambdas/user-delete/index.ts')).toContain('withLogging(');
  });

  it('--export elige otro export', async () => {
    repo.write('lambdas/order-list/index.ts', 'export const main = async () => 1;\nexport const handler = async () => 2;\n');
    await wrap('--export', 'main', '--filter', 'order-*', '--write');
    const text = repo.read('lambdas/order-list/index.ts');
    expect(text).toContain('export const main = withLogging(async () => 1);');
    expect(text).toContain('export const handler = async () => 2;');
  });

  it('respeta el handlerExport de boiled.config.json', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], config: { handlerExport: 'main' } });
    await wrap('--write');
    expect(repo.read('lambdas/uno/index.ts')).toContain('export const main = withLogging(async (');
  });

  it('omite con aviso las lambdas sin handler y las que ya usan ese nombre para otra cosa', async () => {
    repo.write('lambdas/order-list/index.ts', 'export const otra = 1;\n');
    repo.write(
      'lambdas/user-create/index.ts',
      'const withLogging = <T>(fn: T): T => fn;\nexport const handler = async () => withLogging(1);\n',
    );
    const res = await wrap('--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toContain('lambdas/order-list/index.ts: no exporta "handler"');
    expect(res.stderr).toContain('lambdas/user-create/index.ts: el nombre "withLogging" ya existe');
    expect(res.stdout).toContain('1 modificado');
    expect(repo.read('lambdas/order-list/index.ts')).toBe('export const otra = 1;\n');
    expect(repo.read('lambdas/user-create/index.ts')).not.toContain('@boiled/shared');
  });

  it('omite con aviso una function que se usa antes de declararse (como const daría error al cargar)', async () => {
    const source = [
      `import * as shared from '@boiled/shared';`,
      '',
      'export const routes = { main: handler };',
      '',
      'async function handler(event: { path: string }) {',
      '  return shared.jsonResponse(200, { p: event.path });',
      '}',
      '',
      'export { handler };',
      '',
    ].join('\n');
    repo.write('lambdas/order-list/index.ts', source);
    const res = await wrap('--filter', 'order-list', '--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toContain('lambdas/order-list/index.ts: "handler" se usa en la línea 3, antes de declararse');
    expect(res.stdout).toContain('Sin cambios');
    expect(repo.read('lambdas/order-list/index.ts')).toBe(source);
  });

  it('sí convierte la function si los usos previos no se ejecutan al cargar el módulo', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        'export { handler };',
        'type Fn = typeof handler;',
        'export const later = (): Fn => handler;',
        'export const obj = { handler: 1 };',
        '',
        'async function handler() {',
        '  return 1;',
        '}',
        'export const routes = { main: handler };',
        '',
      ].join('\n'),
    );
    const res = await wrap('--filter', 'order-list', '--write');
    expect(res.stderr).toBe('');
    expect(repo.read('lambdas/order-list/index.ts')).toContain('const handler = withLogging(async function handler() {\n  return 1;\n});');
  });

  it('reconoce el envoltorio importado con alias o como namespace: no envuelve dos veces', async () => {
    const alias = [
      `import { jsonResponse, withLogging as wl } from '@boiled/shared';`,
      '',
      'export const handler = wl(async (event: { path: string }) => jsonResponse(200, { p: event.path }));',
      '',
    ].join('\n');
    const namespace = [
      `import * as shared from '@boiled/shared';`,
      '',
      'export const handler = shared.withLogging(async (event: { path: string }) => shared.jsonResponse(200, { p: event.path }));',
      '',
    ].join('\n');
    repo.write('lambdas/order-list/index.ts', alias);
    repo.write('lambdas/user-create/index.ts', namespace);
    const res = await wrap('--filter', 'order-list', '--filter', 'user-create', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Sin cambios');
    expect(repo.read('lambdas/order-list/index.ts')).toBe(alias);
    expect(repo.read('lambdas/user-create/index.ts')).toBe(namespace);
  });

  it('reutiliza el alias o el namespace ya importado en vez de añadir otro import', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      `import { withLogging as wl } from '@boiled/shared';\n\nexport const otro = wl(async () => 0);\nexport const handler = async () => 1;\n`,
    );
    repo.write(
      'lambdas/user-create/index.ts',
      `import * as shared from '@boiled/shared';\n\nexport const handler = async () => shared.jsonResponse(200, {});\n`,
    );
    await wrap('--filter', 'order-list', '--filter', 'user-create', '--write');

    expect(repo.read('lambdas/order-list/index.ts')).toBe(
      `import { withLogging as wl } from '@boiled/shared';\n\nexport const otro = wl(async () => 0);\nexport const handler = wl(async () => 1);\n`,
    );
    expect(repo.read('lambdas/user-create/index.ts')).toBe(
      `import * as shared from '@boiled/shared';\n\nexport const handler = shared.withLogging(async () => shared.jsonResponse(200, {}));\n`,
    );
    expect((await wrap('--write')).stdout).not.toContain('order-list');
  });

  it('en un archivo con LF y CRLF mezclados solo cambia las líneas que enseña el diff', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      'export const handler = async () => ({ statusCode: 200, body: "" });\r\n// lf suelto\n// otra\r\n',
    );
    const dry = await wrap('--filter', 'order-list');
    expect(dry.stdout).not.toMatch(/^[+-].*(lf suelto|otra)/m);
    await wrap('--filter', 'order-list', '--write');
    expect(repo.read('lambdas/order-list/index.ts')).toBe(
      `import { withLogging } from '@boiled/shared';\r\n\r\n` +
        'export const handler = withLogging(async () => ({ statusCode: 200, body: "" }));\r\n// lf suelto\n// otra\r\n',
    );
  });

  it('--json describe el plan', async () => {
    const res = await wrap('--json');
    const data = res.json<{ dryRun: boolean; applied: boolean; summary: { modify: number } }>();
    expect(data).toMatchObject({ dryRun: true, applied: false });
    expect(data.summary.modify).toBe(3);
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], eol: '\r\n' });
    await wrap('--write');
    const text = repo.read('lambdas/uno/index.ts');
    expect(text).toContain(`import { jsonResponse, withLogging } from '@boiled/shared';\r\n`);
    expect(text).toContain('export const handler = withLogging(async (\r\n');
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it.each([
    [['--with', 'with-logging', '--from', '@boiled/shared']],
    [['--with', 'withLogging', '--from', 'mal módulo']],
    [['--with', 'withLogging', '--from', '@boiled/shared', '--export', '../x']],
    [['--with', 'withLogging']],
  ])('rechaza argumentos inválidos %j', async (argv) => {
    const res = await run(...argv, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
    expect(repo.read('lambdas/user-create/index.ts')).not.toContain('withLogging');
  });

  it('aguanta 150 lambdas', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: 150 });
    const res = await wrap('--write', '--summary');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('150 modificados');
    expect((await wrap('--write')).stdout).toContain('Sin cambios');
  }, 60_000);
});
