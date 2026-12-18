// Prueba modelo para un comando: monorepo temporal + runCommand.
// Cubre lo que TODO comando que escribe debe cumplir: dry-run por defecto,
// --write, idempotencia, --filter, --json, EOL y errores con código ≠ 0.
import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RegistryEntry } from '../commands/index.ts';
import { commands } from './examples.ts';
import { createTempMonorepo, runCommand, type TempMonorepo } from './index.ts';

// Un comando real ya está en el registro: no hace falta pasar `registry`.
const registry: RegistryEntry[] = [
  { names: commands.map((command) => command.name), load: async () => ({ commands }) },
];

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['example', ...argv], { cwd: repo.root, registry });

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

describe('example scaffold', () => {
  it('por defecto solo simula', async () => {
    const res = await run('scaffold', 'pagos');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('+ crear     lambdas/pagos/index.ts');
    expect(res.stdout).toContain('dry-run');
    expect(repo.exists('lambdas/pagos/index.ts')).toBe(false);
  });

  it('con --write crea los archivos y repetirlo no cambia nada', async () => {
    expect((await run('scaffold', 'pagos', '--write')).code).toBe(0);
    expect(repo.read('lambdas/pagos/index.ts')).toContain('export const handler');
    expect(repo.exists('lambdas/pagos/index.test.ts')).toBe(true);

    const again = await run('scaffold', 'pagos', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
  });

  it('no sobrescribe un archivo modificado salvo con --force', async () => {
    repo.write('lambdas/user-create/index.ts', '// mi código\n');
    const blocked = await run('scaffold', 'user-create', '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('--force');
    expect(repo.read('lambdas/user-create/index.ts')).toBe('// mi código\n');

    expect((await run('scaffold', 'user-create', '--write', '--force')).code).toBe(0);
    expect(repo.read('lambdas/user-create/index.ts')).toContain('export const handler');
  });

  it.each(['Pagos', '../pagos', 'a/b'])('rechaza el nombre %j', async (name) => {
    const res = await run('scaffold', name, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
  });
});

describe('example replace', () => {
  it('muestra el diff y respeta --filter', async () => {
    const res = await run('replace', '--from', 'jsonResponse(200', '--to', 'jsonResponse(201', '--filter', 'user-*');
    expect(res.stdout).toContain('~ modificar lambdas/user-create/index.ts');
    expect(res.stdout).toContain('+  return jsonResponse(201');
    expect(res.stdout).not.toContain('order-list');
  });

  it('--json describe el plan', async () => {
    const res = await run('replace', '--from', '200', '--to', '201', '--json');
    const data = res.json<{ dryRun: boolean; summary: { modify: number }; changes: { path: string }[] }>();
    expect(data.dryRun).toBe(true);
    expect(data.summary.modify).toBe(3);
    expect(data.changes[0]?.path).toBe('lambdas/order-list/index.ts');
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], eol: '\r\n' });
    await run('replace', '--from', '200', '--to', '201', '--write');
    const text = repo.read('lambdas/uno/index.ts');
    expect(text).toContain('jsonResponse(201');
    expect(text.split('\r\n').join('')).not.toContain('\n');
  });
});

describe('example rename-export', () => {
  it('renombra con ts-morph y es idempotente', async () => {
    const first = await run('rename-export', '--to', 'main', '--write');
    expect(first.stdout).toContain('Hecho: 3 modificados.');
    expect(repo.read('lambdas/order-list/index.ts')).toContain('export const main = async (');

    const second = await run('rename-export', '--to', 'main', '--write');
    expect(second.stdout).toContain('Sin cambios');
  });

  it('valida sus argumentos', async () => {
    expect((await run('rename-export')).code).toBe(2);
    expect((await run('rename-export', '--to', 'no-vale')).code).toBe(2);
  });
});

describe('example list', () => {
  it('imprime una tabla o JSON', async () => {
    const text = await run('list', '--filter', 'user-*');
    expect(text.stdout).toBe(
      'user-create  lambdas/user-create/index.ts\nuser-delete  lambdas/user-delete/index.ts\n\n2 lambdas.\n',
    );
    expect((await run('list', '--json')).json()).toHaveLength(3);
  });

  it('falla con código 1 y una pista si no hay resultados', async () => {
    const res = await run('list', '--filter', 'nada-*');
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('Pista:');
  });

  it('funciona desde un subdirectorio y con --root', async () => {
    const inside = await runCommand(['example', 'list', '--json'], {
      cwd: repo.path('lambdas', 'user-create'),
      registry,
    });
    expect(inside.json()).toHaveLength(3);
    const outside = await runCommand(['example', 'list', '--json', '--root', repo.root], {
      cwd: os.tmpdir(),
      registry,
    });
    expect(outside.json()).toHaveLength(3);
  });
});
