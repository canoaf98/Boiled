import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', 'rename-function', ...argv], { cwd: repo.root });

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

describe('mod rename-function', () => {
  it('por defecto solo simula y muestra el diff', async () => {
    const before = repo.read('packages/shared/src/index.ts');
    const res = await run('--from', 'jsonResponse', '--to', 'json');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('~ modificar packages/shared/src/index.ts');
    expect(res.stdout).toContain('~ modificar lambdas/user-create/index.ts');
    expect(res.stdout).toContain('-export function jsonResponse(');
    expect(res.stdout).toContain('+export function json(');
    expect(res.stdout).toContain('dry-run');
    expect(res.stdout).toContain('4 modificados');
    expect(repo.read('packages/shared/src/index.ts')).toBe(before);
  });

  it('con --write renombra la declaración, los imports entre paquetes y los usos', async () => {
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 4 modificados');

    expect(repo.read('packages/shared/src/index.ts')).toContain('export function json(statusCode');
    for (const name of repo.lambdaNames) {
      const handler = repo.read(`lambdas/${name}/index.ts`);
      expect(handler).toContain(`import { json } from '@boiled/shared';`);
      expect(handler).toContain('return json(200,');
      expect(handler).not.toContain('jsonResponse');
    }
  });

  it('es idempotente: la segunda vez no cambia nada', async () => {
    await run('--from', 'jsonResponse', '--to', 'json', '--write');
    const again = await run('--from', 'jsonResponse', '--to', 'json', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(again.stderr).toContain('ninguna función "jsonResponse"');
  });

  it('renombra el handler y también su uso en las pruebas (import relativo)', async () => {
    const res = await run('--from', 'handler', '--to', 'main', '--filter', 'user-create', '--write');
    expect(res.code).toBe(0);

    expect(repo.read('lambdas/user-create/index.ts')).toContain('export const main = async (');
    const test = repo.read('lambdas/user-create/index.test.ts');
    expect(test).toContain(`import { main } from './index.ts';`);
    expect(test).toContain('await main(createApiEvent(');
    // --filter deja fuera al resto de lambdas.
    expect(repo.read('lambdas/user-delete/index.ts')).toContain('export const handler');
    expect(repo.read('lambdas/user-delete/index.test.ts')).toContain(`import { handler } from './index.ts';`);
  });

  it('no toca imports del mismo nombre que vienen de otro módulo', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        `import { jsonResponse } from 'otra-libreria';`,
        `export const handler = async () => jsonResponse(200, {});`,
        '',
      ].join('\n'),
    );
    await run('--from', 'jsonResponse', '--to', 'json', '--write');
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`import { jsonResponse } from 'otra-libreria';`);
    expect(repo.read('lambdas/user-create/index.ts')).toContain(`import { json } from '@boiled/shared';`);
  });

  it('sigue los reexports, los alias y los imports de espacio de nombres', async () => {
    repo.write('packages/shared/src/http.ts', 'export function jsonResponse(code: number) {\n  return { code };\n}\n');
    repo.write('packages/shared/src/index.ts', `export { jsonResponse } from './http.ts';\nexport * from './otros.ts';\n`);
    repo.write('packages/shared/src/otros.ts', 'export const otro = 1;\n');
    repo.write(
      'lambdas/order-list/index.ts',
      [
        `import { jsonResponse as respond } from '@boiled/shared';`,
        `import * as shared from '@boiled/shared';`,
        `export const handler = async () => [respond(200), shared.jsonResponse(201)];`,
        '',
      ].join('\n'),
    );

    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write');
    expect(res.code).toBe(0);
    expect(repo.read('packages/shared/src/http.ts')).toContain('export function json(code');
    expect(repo.read('packages/shared/src/index.ts')).toContain(`export { json } from './http.ts';`);
    const handler = repo.read('lambdas/order-list/index.ts');
    expect(handler).toContain(`import { json as respond } from '@boiled/shared';`);
    expect(handler).toContain('[respond(200), shared.json(201)]');
    expect(repo.read('lambdas/user-create/index.ts')).toContain(`import { json } from '@boiled/shared';`);
  });

  it('entiende "export { f }", sobrecargas, typeof y componentes TSX', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], web: true });
    repo.write(
      'packages/shared/src/index.ts',
      [
        'function fmt(value: string): string;',
        'function fmt(value: number): string;',
        'function fmt(value: unknown): string {',
        '  return String(value);',
        '}',
        'type Fmt = typeof fmt;',
        'export { fmt };',
        'export type { Fmt };',
        '',
      ].join('\n'),
    );
    repo.write(
      'webs/admin/src/Total.tsx',
      `import { fmt } from '@boiled/shared';\nexport const Total = () => <b title={fmt(1)}>{fmt('a')}</b>;\n`,
    );
    const res = await run('--from', 'fmt', '--to', 'format', '--write');
    expect(res.code).toBe(0);

    const shared = repo.read('packages/shared/src/index.ts');
    expect(shared).not.toMatch(/\bfmt\b/);
    expect(shared).toContain('function format(value: unknown): string {');
    expect(shared).toContain('type Fmt = typeof format;');
    expect(shared).toContain('export { format };');
    expect(repo.read('webs/admin/src/Total.tsx')).toBe(
      `import { format } from '@boiled/shared';\nexport const Total = () => <b title={format(1)}>{format('a')}</b>;\n`,
    );
  });

  it('respeta las variables locales que tapan el nombre', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        'function parse(text: string) {',
        '  return JSON.parse(text);',
        '}',
        'function otra() {',
        `  const parse = (x: number) => x; // otra cosa distinta`,
        '  return parse(1);',
        '}',
        `export const handler = async () => [parse('{}'), otra(), 'parse'];`,
        '',
      ].join('\n'),
    );
    await run('--from', 'parse', '--to', 'parseOrder', '--filter', 'order-*', '--write');
    const text = repo.read('lambdas/order-list/index.ts');
    expect(text).toContain('function parseOrder(text: string)');
    expect(text).toContain('const parse = (x: number) => x;');
    expect(text).toContain('return parse(1);');
    expect(text).toContain(`[parseOrder('{}'), otra(), 'parse']`);
  });

  it('falla sin escribir nada si el nombre nuevo ya existe en el mismo ámbito', async () => {
    repo.write(
      'packages/shared/src/index.ts',
      'export function jsonResponse() {\n  return 1;\n}\nexport function json() {\n  return 2;\n}\n',
    );
    const before = repo.read('lambdas/user-create/index.ts');
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('"json" ya existe');
    expect(res.stderr).toContain('packages/shared/src/index.ts');
    expect(repo.read('lambdas/user-create/index.ts')).toBe(before);
  });

  it('falla si una variable o parámetro local con el nombre nuevo taparía a la función', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        `import { jsonResponse } from '@boiled/shared';`,
        '',
        'export async function handler(event: { path: string }) {',
        '  const json = JSON.stringify({ id: event.path });',
        '  return jsonResponse(200, json);',
        '}',
        '',
      ].join('\n'),
    );
    repo.write(
      'lambdas/user-delete/index.ts',
      `import { jsonResponse } from '@boiled/shared';\n\nexport const handler = async (json: string) => [1].map(() => jsonResponse(200, json));\n`,
    );
    const before = repo.read('packages/shared/src/index.ts');
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('lambdas/order-list/index.ts:4 (variable o parámetro local "json"');
    expect(res.stderr).toContain('lambdas/user-delete/index.ts:3 (variable o parámetro local "json"');
    expect(res.stderr).not.toContain('user-create');
    expect(repo.read('packages/shared/src/index.ts')).toBe(before);
  });

  it('una variable local con el nombre nuevo no molesta si no tapa ningún uso', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        `import { jsonResponse } from '@boiled/shared';`,
        '',
        'const texto = (): string => {',
        '  const json = "{}";',
        '  return json;',
        '};',
        'export const handler = async () => jsonResponse(200, texto());',
        '',
      ].join('\n'),
    );
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write');
    expect(res.code).toBe(0);
    expect(repo.read('lambdas/order-list/index.ts')).toContain('export const handler = async () => json(200, texto());');
  });

  it('sigue el nombre en el import dinámico desestructurado y en la factoría de vi.mock', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        'export const handler = async () => {',
        `  const { jsonResponse: jr } = await import('@boiled/shared');`,
        `  const { jsonResponse } = await import('@boiled/shared');`,
        `  const directo = (await import('@boiled/shared')).jsonResponse;`,
        '  return [jr(200, {}), jsonResponse(200, {}), directo(200, {})];',
        '};',
        '',
      ].join('\n'),
    );
    repo.write(
      'lambdas/order-list/index.test.ts',
      [
        `import { expect, it, vi } from 'vitest';`,
        `import { jsonResponse } from '@boiled/shared';`,
        '',
        `vi.mock('@boiled/shared', async (orig) => ({ ...(await orig<typeof import('@boiled/shared')>()), jsonResponse: vi.fn() }));`,
        `vi.mock('otro-modulo', () => ({ jsonResponse: 1 }));`,
        '',
        `it('usa el mock', () => {`,
        '  expect(jsonResponse).not.toHaveBeenCalled();',
        '});',
        '',
      ].join('\n'),
    );
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(repo.read('lambdas/order-list/index.ts')).toBe(
      [
        'export const handler = async () => {',
        `  const { json: jr } = await import('@boiled/shared');`,
        `  const { json: jsonResponse } = await import('@boiled/shared');`,
        `  const directo = (await import('@boiled/shared')).json;`,
        '  return [jr(200, {}), jsonResponse(200, {}), directo(200, {})];',
        '};',
        '',
      ].join('\n'),
    );
    const test = repo.read('lambdas/order-list/index.test.ts');
    expect(test).toContain(`import { json } from '@boiled/shared';`);
    expect(test).toContain(`>()), json: vi.fn() }));`);
    expect(test).toContain(`vi.mock('otro-modulo', () => ({ jsonResponse: 1 }));`);
    expect(test).toContain('expect(json).not.toHaveBeenCalled();');
    // Idempotente: la segunda vez ya no hay nada que renombrar.
    expect((await run('--from', 'jsonResponse', '--to', 'json', '--write')).stdout).toContain('Sin cambios');
  });

  it('avisa con archivo y línea de los usos que no sabe seguir tras un import dinámico', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      [
        'export const handler = async () => {',
        `  const shared = await import('@boiled/shared');`,
        '  return shared.jsonResponse(200, {});',
        '};',
        '',
      ].join('\n'),
    );
    const res = await run('--from', 'jsonResponse', '--to', 'json');
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('Aviso: lambdas/order-list/index.ts:3: queda "jsonResponse" sin renombrar');
  });

  it('también detecta el choque en un archivo que solo importa la función', async () => {
    repo.write(
      'lambdas/order-list/index.ts',
      `import { jsonResponse } from '@boiled/shared';\nconst json = 1;\nexport const handler = async () => jsonResponse(json, {});\n`,
    );
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write');
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('lambdas/order-list/index.ts');
    expect(repo.read('packages/shared/src/index.ts')).toContain('jsonResponse');
  });

  it('avisa si la función no existe y sale con 0', async () => {
    const res = await run('--from', 'noExiste', '--to', 'otra');
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('ninguna función "noExiste"');
    expect(res.stdout).toContain('Sin cambios');
  });

  it('--json describe el plan', async () => {
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--json');
    const data = res.json<{ dryRun: boolean; summary: { modify: number }; changes: { path: string }[] }>();
    expect(data.dryRun).toBe(true);
    expect(data.summary.modify).toBe(4);
    expect(data.changes.map((change) => change.path)).toContain('packages/shared/src/index.ts');
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], eol: '\r\n' });
    await run('--from', 'handler', '--to', 'main', '--write');
    const text = repo.read('lambdas/uno/index.ts');
    expect(text).toContain('export const main = async (\r\n');
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it.each([
    [['--from', 'a-b', '--to', 'c']],
    [['--from', 'a', '--to', 'class']],
    [['--from', 'a', '--to', '../x']],
    [['--from', 'igual', '--to', 'igual']],
    [['--from', 'a']],
  ])('rechaza argumentos inválidos %j', async (argv) => {
    const res = await run(...argv, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
  });

  it('aguanta 150 lambdas', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: 150 });
    const res = await run('--from', 'jsonResponse', '--to', 'json', '--write', '--summary');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('151 modificados');
    expect(repo.read('lambdas/lambda-150/index.ts')).toContain('return json(200');
  }, 60_000);
});
