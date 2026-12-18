import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', 'replace-text', ...argv], { cwd: repo.root });
const HANDLER = 'lambdas/user-create/index.ts';

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

describe('mod replace-text', () => {
  it('por defecto solo simula: diff e informe por archivo', async () => {
    const before = repo.read(HANDLER);
    const res = await run('--pattern', 'jsonResponse', '--replacement', 'respuesta', '--target', 'handlers');

    expect(res.code).toBe(0);
    expect(res.stdout).toMatch(/lambdas\/user-create\/index\.ts\s+2 reemplazos/);
    expect(res.stdout).toContain('Total: 6 reemplazos en 3 archivos.');
    expect(res.stdout).toContain(`~ modificar ${HANDLER}`);
    expect(res.stdout).toContain('+  return respuesta(200');
    expect(res.stdout).toContain('dry-run');
    expect(repo.read(HANDLER)).toBe(before);
  });

  it('con --write aplica y la segunda vez no cambia nada', async () => {
    const res = await run('--pattern', 'jsonResponse', '--replacement', 'respuesta', '--target', 'handlers', '--write');
    expect(res.code).toBe(0);
    expect(repo.read(HANDLER)).not.toContain('jsonResponse');
    expect(repo.read(HANDLER)).toContain('return respuesta(200');

    const again = await run('--pattern', 'jsonResponse', '--replacement', 'respuesta', '--target', 'handlers', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
  });

  it('admite grupos de captura en el reemplazo', async () => {
    await run('--pattern', `lambda: '(\\w+)-(\\w+)'`, '--replacement', `lambda: '$2_$1'`, '--target', 'handlers', '--write');
    expect(repo.read(HANDLER)).toContain(`lambda: 'create_user'`);
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`lambda: 'list_order'`);
  });

  it('por defecto recorre todo el TypeScript y --filter lo acota', async () => {
    const res = await run('--pattern', 'user-create', '--replacement', 'alta', '--filter', 'user-create', '--write');
    expect(res.code).toBe(0);
    expect(repo.read(HANDLER)).toContain(`lambda: 'alta'`);
    expect(repo.read('lambdas/user-create/index.test.ts')).toContain(`describe('alta'`);
    // package.json no es TypeScript: no entra en --target sources.
    expect(repo.read('lambdas/user-create/package.json')).toContain('lambda-user-create');

    const other = await run('--pattern', 'statusCode', '--replacement', 'x', '--filter', 'lambdas/order-*', '--write');
    expect(other.stdout).toContain('lambdas/order-list/index.test.ts');
    expect(repo.read('lambdas/user-create/index.test.ts')).toContain('statusCode');
  });

  it('--ignore-case y --flags', async () => {
    await run('--pattern', 'JSONRESPONSE', '--replacement', 'r', '--target', 'handlers', '-i', '--write');
    expect(repo.read(HANDLER)).not.toContain('jsonResponse');

    // Con m, ^ casa al principio de cada línea.
    await run('--pattern', '^import ', '--replacement', 'import  ', '--flags', 'm', '--target', 'handlers', '--write');
    expect(repo.read(HANDLER).match(/^import {2}/gm)).toHaveLength(2);
  });

  it('--literal toma el patrón y el reemplazo tal cual', async () => {
    repo.write(HANDLER, 'const a = f(x.y) + fxxy;\n');
    const res = await run('--pattern', 'f(x.y)', '--replacement', '$1 $&', '--literal', '--filter', 'user-create', '--write');
    expect(res.code).toBe(0);
    expect(repo.read(HANDLER)).toBe('const a = $1 $& + fxxy;\n');
  });

  it('conserva CRLF y deja usar $ por línea', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['user-create'], eol: '\r\n' });
    const res = await run('--pattern', ';$', '--replacement', '; // fin', '--flags', 'm', '--target', 'handlers', '--write');
    expect(res.code).toBe(0);

    const text = repo.read(HANDLER);
    expect(text).toContain(`from 'aws-lambda'; // fin\r\n`);
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('con --glob alcanza archivos que no son TypeScript', async () => {
    repo.write('lambdas/user-create/README.md', '# Lambda user-create\n');
    const res = await run('--pattern', '^# Lambda', '--replacement', '# Función', '--flags', 'm', '--glob', '**/README.md', '--write');
    expect(res.code).toBe(0);
    expect(repo.read('lambdas/user-create/README.md')).toBe('# Función user-create\n');
  });

  it('se niega a tocar binarios, node_modules y archivos de bloqueo', async () => {
    repo.write('yarn.lock', 'handler@1.0.0:\n');
    repo.write('lambdas/user-create/yarn.lock', 'handler@1.0.0:\n');
    repo.write('lambdas/user-create/node_modules/dep/index.ts', 'export const handler = 1;\n');
    repo.write('lambdas/user-create/logo.png', 'handler');
    repo.write('lambdas/user-create/datos.dat', 'handler\u0000\u0001');
    repo.write('lambdas/user-create/notas.txt', 'handler\n');

    const res = await run('--pattern', 'handler', '--replacement', 'main', '--glob', '**/*', '--write');
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('se omite yarn.lock: es un archivo de bloqueo');
    expect(res.stderr).toContain('se omite lambdas/user-create/yarn.lock');
    expect(res.stderr).toContain('se omite lambdas/user-create/logo.png: es un archivo binario');
    expect(res.stderr).toContain('se omite lambdas/user-create/datos.dat: no parece texto');

    expect(repo.read('yarn.lock')).toBe('handler@1.0.0:\n');
    expect(repo.read('lambdas/user-create/yarn.lock')).toBe('handler@1.0.0:\n');
    expect(repo.read('lambdas/user-create/node_modules/dep/index.ts')).toBe('export const handler = 1;\n');
    expect(repo.read('lambdas/user-create/logo.png')).toBe('handler');
    expect(repo.read('lambdas/user-create/datos.dat')).toBe('handler\u0000\u0001');
    // Lo que sí es texto se cambia.
    expect(repo.read('lambdas/user-create/notas.txt')).toBe('main\n');
    expect(repo.read(HANDLER)).toContain('export const main');
  });

  it('respeta "exclude" de boiled.config.json', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['user-create'], config: { exclude: ['packages/shared/**'] } });
    await run('--pattern', 'jsonResponse', '--replacement', 'r', '--write');
    expect(repo.read('packages/shared/src/index.ts')).toContain('jsonResponse');
    expect(repo.read(HANDLER)).not.toContain('jsonResponse');
  });

  it('--json incluye el número de reemplazos por archivo', async () => {
    const res = await run('--pattern', 'jsonResponse', '--replacement', 'r', '--target', 'handlers', '--filter', 'user-*', '--json');
    const data = res.json<{
      dryRun: boolean;
      totalReplacements: number;
      replacements: { file: string; count: number }[];
      changes: { path: string }[];
    }>();
    expect(data.dryRun).toBe(true);
    expect(data.totalReplacements).toBe(4);
    expect(data.replacements).toEqual([
      { file: 'lambdas/user-create/index.ts', count: 2 },
      { file: 'lambdas/user-delete/index.ts', count: 2 },
    ]);
    expect(data.changes.map((change) => change.path)).toEqual(data.replacements.map((item) => item.file));
  });

  it('si el patrón no aparece, lo dice y sale con 0', async () => {
    const res = await run('--pattern', 'noExisteEnNingunSitio', '--replacement', 'x', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('El patrón no cambia nada');
    expect(res.stdout).toContain('Sin cambios');
  });

  it.each([
    [['--pattern', '(', '--replacement', 'x'], 2, 'no es una expresión regular válida'],
    [['--pattern', '', '--replacement', 'x'], 2, 'vacío'],
    [['--pattern', 'a', '--replacement', 'x', '--flags', 'z'], 2, '--flags'],
    [['--pattern', 'a', '--replacement', 'x', '--target', 'todo'], 2, '--target'],
    [['--pattern', 'a'], 2, '--replacement'],
    [['--pattern', 'a', '--replacement', 'x', '--filter', 'nada-*'], 1, 'No hay ningún archivo'],
  ])('rechaza %j', async (argv, code, message) => {
    const before = repo.read(HANDLER);
    const res = await run(...argv, '--write');
    expect(res.code).toBe(code);
    expect(res.stderr).toContain(message);
    expect(repo.read(HANDLER)).toBe(before);
  });
});

describe('mod replace-text: BOM y Unicode', () => {
  it('un patrón anclado con ^ llega a la primera línea de un archivo con BOM, y el BOM se conserva', async () => {
    const original = repo.read(HANDLER);
    repo.write(HANDLER, `﻿${original.replaceAll('\n', '\r\n')}`);

    const res = await run('--pattern', '^import type', '--replacement', 'import  type', '--filter', 'user-create', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Total: 1 reemplazo en 1 archivo.');
    const after = repo.read(HANDLER);
    expect(after.startsWith('﻿import  type {')).toBe(true);
    expect(after.split('﻿')).toHaveLength(2); // Un solo BOM.
    expect(after).toBe(`﻿${original.replace('import type', 'import  type').replaceAll('\n', '\r\n')}`);

    // Idempotente: la segunda vez no hay nada que cambiar.
    const again = await run('--pattern', '^import type', '--replacement', 'import  type', '--filter', 'user-create', '--write');
    expect(again.stdout).toContain('Sin cambios');
  });

  it('entiende las clases Unicode igual que find text', async () => {
    repo.write('lambdas/user-create/extra.ts', "export const AÑO = 'niño';\n");
    const res = await run('--pattern', '\\p{Lu}{3}', '--replacement', 'YEAR', '--filter', 'extra.ts', '--write');
    expect(res.code).toBe(0);
    expect(repo.read('lambdas/user-create/extra.ts')).toBe("export const YEAR = 'niño';\n");
  });
});
