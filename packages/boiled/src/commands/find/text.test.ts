import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';
import type { Match, UnitCount } from './shared.ts';
import { compilePattern, searchText } from './text.ts';

let repo: TempMonorepo;
beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

const run = (...argv: string[]) => runCommand(argv, { cwd: repo.root });

describe('searchText', () => {
  it('da línea y columna desde 1 y todas las apariciones de una línea', () => {
    const matches = searchText('a.ts', 'uno\n  foo y foo\n', compilePattern('foo', false));
    expect(matches).toEqual([
      { file: 'a.ts', line: 2, column: 3, text: '  foo y foo' },
      { file: 'a.ts', line: 2, column: 9, text: '  foo y foo' },
    ]);
  });

  it('no se cuelga con patrones que pueden coincidir con nada', () => {
    expect(searchText('a.ts', 'aab\n\nb', compilePattern('a*', false)).map((m) => m.column)).toEqual([1]);
    expect(searchText('a.ts', 'abc', compilePattern('^', false))).toEqual([]);
  });

  it('quita el \\r de los archivos CRLF', () => {
    const [match] = searchText('a.ts', 'uno\r\ndos\r\n', compilePattern('dos$', false));
    expect(match).toEqual({ file: 'a.ts', line: 2, column: 1, text: 'dos' });
  });
});

describe('find text', () => {
  it('imprime ruta:línea:columna: texto y el resumen', async () => {
    const res = await run('find', 'text', 'jsonResponse\\(200');
    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(res.stdout).toContain(
      "lambdas/user-create/index.ts:8:10:   return jsonResponse(200, { lambda: 'user-create', path: event.path });",
    );
    expect(res.stdout).toContain('3 coincidencias en 3 archivos.');
    expect(res.stdout).not.toContain('\\');
  });

  it('--json devuelve { file, line, column, text }', async () => {
    const res = await run('find', 'text', "lambda: 'user-create'", '--json');
    const json = res.json<Match[]>();
    expect(json).toHaveLength(2);
    expect(json[0]).toEqual({
      file: 'lambdas/user-create/index.test.ts',
      line: 10,
      column: 44,
      text: "    expect(JSON.parse(res.body)).toEqual({ lambda: 'user-create', path: '/user-create' });",
    });
    expect(json[1]?.file).toBe('lambdas/user-create/index.ts');
  });

  it('--filter acota los archivos', async () => {
    const res = await run('find', 'text', 'handler', '--filter', 'user-*', '--filter', '!*.test.ts', '--json');
    const files = new Set(res.json<Match[]>().map((match) => match.file));
    expect([...files]).toEqual(['lambdas/user-create/index.ts', 'lambdas/user-delete/index.ts']);
  });

  it('--target elige el conjunto de archivos', async () => {
    const handlers = (await run('find', 'text', 'describe\\(', '--target', 'handlers', '--json')).json<Match[]>();
    expect(handlers).toEqual([]);
    const tests = (await run('find', 'text', 'describe\\(', '--target', 'tests', '--json')).json<Match[]>();
    expect(tests).toHaveLength(3);
    const pkgs = (await run('find', 'text', '"private": true', '--target', 'package-json', '--json')).json<Match[]>();
    expect(pkgs.map((match) => match.file)).toContain('packages/shared/package.json');
  });

  it('distingue mayúsculas salvo con --ignore-case / -i', async () => {
    expect((await run('find', 'text', 'JSONRESPONSE', '--json')).json()).toEqual([]);
    const long = (await run('find', 'text', 'JSONRESPONSE\\(200', '--ignore-case', '--json')).json<Match[]>();
    const short = (await run('find', 'text', 'JSONRESPONSE\\(200', '-i', '--json')).json<Match[]>();
    expect(long).toHaveLength(3);
    expect(short).toEqual(long);
  });

  it('nunca entra en node_modules, dist ni en lo excluido por la configuración', async () => {
    repo.write('lambdas/user-create/node_modules/dep/index.ts', 'export const AGUJA = 1;\n');
    repo.write('lambdas/user-create/dist/index.ts', 'export const AGUJA = 2;\n');
    repo.write('lambdas/user-create/util.ts', 'export const AGUJA = 3;\n');
    repo.write('packages/shared/src/types.d.ts', 'export declare const AGUJA: number;\n');
    const json = (await run('find', 'text', 'AGUJA', '--json')).json<Match[]>();
    expect(json.map((match) => match.file)).toEqual(['lambdas/user-create/util.ts']);

    repo.write('boiled.config.json', JSON.stringify({ exclude: ['lambdas/user-create/**'] }));
    expect((await run('find', 'text', 'AGUJA', '--json')).json()).toEqual([]);
  });

  it('--context muestra las líneas vecinas al estilo de grep', async () => {
    const res = await run('find', 'text', 'return jsonResponse', '--context', '1', '--filter', 'order-list');
    expect(res.stdout).toContain(
      [
        'lambdas/order-list/index.ts-7- ): Promise<APIGatewayProxyResult> => {',
        "lambdas/order-list/index.ts:8:3:   return jsonResponse(200, { lambda: 'order-list', path: event.path });",
        'lambdas/order-list/index.ts-9- };',
      ].join('\n'),
    );

    const json = (await run('find', 'text', 'return jsonResponse', '-C', '1', '--filter', 'order-list', '--json')).json<Match[]>();
    expect(json[0]?.before).toEqual([{ line: 7, text: '): Promise<APIGatewayProxyResult> => {' }]);
    expect(json[0]?.after).toEqual([{ line: 9, text: '};' }]);
  });

  it('--context no repite líneas y separa los bloques con --', async () => {
    repo.write('lambdas/order-list/notas.ts', ['a', 'X1', 'X2', 'b', 'c', 'd', 'e', 'X3', 'f'].join('\n'));
    const res = await run('find', 'text', 'X\\d', '--context', '1', '--filter', 'notas.ts');
    expect(res.stdout).toBe(
      [
        'lambdas/order-list/notas.ts-1- a',
        'lambdas/order-list/notas.ts:2:1: X1',
        'lambdas/order-list/notas.ts:3:1: X2',
        'lambdas/order-list/notas.ts-4- b',
        '--',
        'lambdas/order-list/notas.ts-7- e',
        'lambdas/order-list/notas.ts:8:1: X3',
        'lambdas/order-list/notas.ts-9- f',
        '',
        '3 coincidencias en 1 archivo.',
        '',
      ].join('\n'),
    );
  });

  it('--count agrupa por lambda o paquete', async () => {
    const res = await run('find', 'text', 'jsonResponse');
    expect(res.stdout).toContain('7 coincidencias en 4 archivos.');

    const counted = await run('find', 'text', 'jsonResponse', '--count');
    expect(counted.stdout).toMatch(/^UNIDAD\s+COINCIDENCIAS\s+ARCHIVOS$/m);
    expect(counted.stdout).toMatch(/^lambdas\/user-create\s+2\s+1$/m);
    expect(counted.stdout).toMatch(/^packages\/shared\s+1\s+1$/m);
    expect(counted.stdout).toContain('7 coincidencias en 4 archivos.');

    const json = (await run('find', 'text', 'jsonResponse', '--count', '--json')).json<UnitCount[]>();
    expect(json).toEqual([
      { unit: 'lambdas/order-list', matches: 2, files: 1 },
      { unit: 'lambdas/user-create', matches: 2, files: 1 },
      { unit: 'lambdas/user-delete', matches: 2, files: 1 },
      { unit: 'packages/shared', matches: 1, files: 1 },
    ]);
  });

  it('sin coincidencias sale con 0 y lo dice', async () => {
    const res = await run('find', 'text', 'esto-no-existe');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('No se encontró el patrón "esto-no-existe"');
    expect(res.stdout).toContain('0 coincidencias en 0 archivos.');
  });

  it('funciona con archivos CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['pagos'], eol: '\r\n' });
    const json = (await run('find', 'text', '=> \\{$', '--target', 'handlers', '--json')).json<Match[]>();
    expect(json).toEqual([
      { file: 'lambdas/pagos/index.ts', line: 7, column: 35, text: '): Promise<APIGatewayProxyResult> => {' },
    ]);
  });

  it('no modifica ningún archivo', async () => {
    const before = repo.read('lambdas/user-create/index.ts');
    await run('find', 'text', 'handler', '--write');
    expect(repo.read('lambdas/user-create/index.ts')).toBe(before);
  });
});

describe('find text: entradas inválidas', () => {
  it('explica una expresión regular mal escrita', async () => {
    const res = await run('find', 'text', 'foo(');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('La expresión regular "foo(" no es válida');
    expect(res.stdout).toBe('');
  });

  it('exige el patrón y no lo acepta vacío', async () => {
    expect((await run('find', 'text')).code).toBe(2);
    const empty = await run('find', 'text', '');
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('no puede estar vacía');
  });

  it('valida --context y --target', async () => {
    const letters = await run('find', 'text', 'x', '--context', 'dos');
    expect(letters.code).toBe(2);
    expect(letters.stderr).toContain('--context');
    expect((await run('find', 'text', 'x', '--context=-1')).code).toBe(2);
    expect((await run('find', 'text', 'x', '--context', '999')).code).toBe(2);
    expect((await run('find', 'text', 'x', '--target', 'todo')).code).toBe(2);
  });
});

describe('find text con 200 lambdas', () => {
  it('recorre 400 archivos en poco tiempo', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: 200 });
    const started = performance.now();
    const res = await run('find', 'text', 'export const handler', '--target', 'lambdas');
    const elapsed = performance.now() - started;
    expect(res.stdout).toContain('200 coincidencias en 200 archivos.');
    expect(elapsed).toBeLessThan(5_000);
  }, 30_000);
});

describe('find text: Unicode y BOM', () => {
  it('entiende las clases Unicode (\\p{Lu}, \\p{L}) como ripgrep', async () => {
    repo.write('lambdas/user-create/extra.ts', "export const AÑO = 'niño';\n");
    const matches = (await run('find', 'text', '\\p{Lu}{3}', '--filter', 'extra.ts', '--json')).json<Match[]>();
    expect(matches.map((m) => [m.line, m.column])).toEqual([[1, 14]]);
    expect(searchText('a.ts', 'el niño', compilePattern('\\p{L}+$', false)).map((m) => m.column)).toEqual([4]);
  });

  it('una clase Unicode mal escrita es un error de uso', async () => {
    const res = await run('find', 'text', '\\p{Mayus}');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('no es válida');
  });

  it('el BOM no forma parte de la primera línea: ^ coincide y la columna es la real', async () => {
    const original = repo.read('lambdas/user-create/index.ts');
    repo.write('lambdas/user-create/index.ts', `﻿${original.replaceAll('\n', '\r\n')}`);
    const first = original.split('\n')[0] ?? '';

    const matches = (await run('find', 'text', '^import type', '--filter', 'user-create', '--target', 'handlers', '--json')).json<Match[]>();
    expect(matches).toEqual([{ file: 'lambdas/user-create/index.ts', line: 1, column: 1, text: first }]);

    const end = (await run('find', 'text', "aws-lambda';$", '--filter', 'user-create', '--target', 'handlers', '--json')).json<Match[]>();
    expect(end[0]?.column).toBe(first.length - "aws-lambda';".length + 1);
    expect((await run('find', 'text', 'import', '--filter', 'user-create')).stdout).not.toContain('﻿');
  });
});
