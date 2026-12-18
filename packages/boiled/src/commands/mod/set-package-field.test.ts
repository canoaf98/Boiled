import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';
import { detectIndent, editPackageJson, looksLikeBrokenJson, parseFieldPath, parseFieldValue } from './set-package-field.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', 'set-package-field', ...argv], { cwd: repo.root });
const PKG = 'lambdas/user-create/package.json';
const readPkg = (file: string) => JSON.parse(repo.read(file)) as Record<string, unknown>;

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create'], web: true });
});
afterEach(() => repo.cleanup());

describe('mod set-package-field', () => {
  it('por defecto solo simula y enseña el diff', async () => {
    const before = repo.read(PKG);
    const res = await run('--path', 'scripts.build', '--value', 'tsc');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`~ modificar ${PKG}`);
    expect(res.stdout).toContain('+    "build": "tsc"');
    expect(res.stdout).toContain('dry-run');
    expect(repo.read(PKG)).toBe(before);
  });

  it('con --write fija el campo en lambdas, webs y paquetes, pero no en la raíz', async () => {
    const root = repo.read('package.json');
    const res = await run('--path', 'scripts.build', '--value', 'tsc', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('4 modificados');
    for (const file of [PKG, 'lambdas/order-list/package.json', 'webs/admin/package.json', 'packages/shared/package.json']) {
      expect((readPkg(file)['scripts'] as Record<string, unknown>)['build']).toBe('tsc');
    }
    expect(repo.read('package.json')).toBe(root);
  });

  it('conserva el orden de las claves y pone las nuevas al final', async () => {
    const keys = Object.keys(readPkg(PKG));
    await run('--path', 'version', '--value', '1.2.3', '--write');
    await run('--path', 'engines.node', '--value', '>=22', '--write');
    await run('--path', 'scripts.build', '--value', 'tsc', '--write');

    const pkg = readPkg(PKG);
    expect(Object.keys(pkg)).toEqual([...keys, 'engines']);
    expect(pkg['version']).toBe('1.2.3');
    expect(pkg['engines']).toEqual({ node: '>=22' });
    expect(Object.keys(pkg['scripts'] as object)).toEqual(['typecheck', 'test', 'build']);
  });

  it('es idempotente', async () => {
    expect((await run('--path', 'engines.node', '--value', '>=22', '--write')).code).toBe(0);
    const after = repo.read(PKG);

    const again = await run('--path', 'engines.node', '--value', '>=22', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(repo.read(PKG)).toBe(after);
  });

  it('interpreta el valor como JSON si puede y como texto si no', async () => {
    await run('--path', 'private', '--value', 'false', '--write');
    await run('--path', 'config.retries', '--value', '3', '--write');
    await run('--path', 'files', '--value', '["dist"]', '--write');
    await run('--path', 'config.node', '--value', '"22"', '--write');
    await run('--path', 'license', '--value', 'MIT', '--write');

    const pkg = readPkg(PKG);
    expect(pkg['private']).toBe(false);
    expect(pkg['config']).toEqual({ retries: 3, node: '22' });
    expect(pkg['files']).toEqual(['dist']);
    expect(pkg['license']).toBe('MIT');
  });

  it('--only limita por tipo y --filter por ruta', async () => {
    await run('--path', 'x', '--value', '1', '--only', 'webs', '--write');
    expect(readPkg('webs/admin/package.json')['x']).toBe(1);
    expect(readPkg(PKG)['x']).toBeUndefined();
    expect(readPkg('packages/shared/package.json')['x']).toBeUndefined();

    await run('--path', 'y', '--value', '2', '--only', 'lambdas', '--filter', 'user-*', '--write');
    expect(readPkg(PKG)['y']).toBe(2);
    expect(readPkg('lambdas/order-list/package.json')['y']).toBeUndefined();
  });

  it('--delete borra el campo y no falla si no existe', async () => {
    const res = await run('--path', 'scripts.test', '--delete', '--only', 'lambdas', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('2 modificados');
    expect(readPkg(PKG)['scripts']).toEqual({ typecheck: 'tsc -p tsconfig.json --noEmit' });
    expect((readPkg('webs/admin/package.json')['scripts'] as Record<string, unknown>)['test']).toBeDefined();

    const again = await run('--path', 'scripts.test', '--delete', '--only', 'lambdas', '--write');
    expect(again.stdout).toContain('Sin cambios');
    expect((await run('--path', 'no.existe.nada', '--delete', '--write')).stdout).toContain('Sin cambios');
  });

  it('conserva la sangría, el salto final (o su ausencia) y CRLF', async () => {
    repo.write(PKG, '{\n    "name": "a",\n    "scripts": {\n        "test": "x"\n    }\n}');
    repo.write('lambdas/order-list/package.json', '{\r\n\t"name": "b",\r\n\t"version": "1.0.0"\r\n}\r\n');
    await run('--path', 'scripts.build', '--value', 'tsc', '--only', 'lambdas', '--write');

    expect(repo.read(PKG)).toBe(
      '{\n    "name": "a",\n    "scripts": {\n        "test": "x",\n        "build": "tsc"\n    }\n}',
    );
    expect(repo.read('lambdas/order-list/package.json')).toBe(
      '{\r\n\t"name": "b",\r\n\t"version": "1.0.0",\r\n\t"scripts": {\r\n\t\t"build": "tsc"\r\n\t}\r\n}\r\n',
    );
  });

  it('no reformatea un archivo si el valor ya era ese', async () => {
    const compact = '{"name":"a",   "version":"1.0.0"}\n';
    repo.write(PKG, compact);
    const res = await run('--path', 'version', '--value', '1.0.0', '--filter', 'user-create', '--write');
    expect(res.stdout).toContain('Sin cambios');
    expect(repo.read(PKG)).toBe(compact);
  });

  it('admite claves con punto escapado', async () => {
    await run('--path', 'exports.\\./feature', '--value', './src/feature.ts', '--filter', 'user-create', '--write');
    expect(readPkg(PKG)['exports']).toEqual({ './feature': './src/feature.ts' });
  });

  it('si un archivo no se puede editar, avisa y no escribe ninguno', async () => {
    repo.write('lambdas/order-list/package.json', '{ roto');
    const before = repo.read(PKG);
    const broken = await run('--path', 'scripts.build', '--value', 'tsc', '--write');
    expect(broken.code).toBe(1);
    expect(broken.stderr).toContain('lambdas/order-list/package.json');
    expect(broken.stderr).toContain('no es JSON válido');
    expect(repo.read(PKG)).toBe(before);

    repo.write('lambdas/order-list/package.json', '{\n  "name": "b",\n  "scripts": "nada"\n}\n');
    const notObject = await run('--path', 'scripts.build', '--value', 'tsc', '--write');
    expect(notObject.code).toBe(1);
    expect(notObject.stderr).toContain('"scripts" no es un objeto');
    expect(repo.read(PKG)).toBe(before);

    // Excluyendo el archivo problemático, el resto sí se aplica.
    const ok = await run('--path', 'scripts.build', '--value', 'tsc', '--filter', '!order-list', '--write');
    expect(ok.code).toBe(0);
    expect(repo.read(PKG)).toContain('"build": "tsc"');
  });

  it('--json produce JSON válido', async () => {
    const res = await run('--path', 'license', '--value', 'MIT', '--only', 'lambdas', '--json');
    const data = res.json<{ dryRun: boolean; summary: { modify: number }; changes: { path: string }[] }>();
    expect(data.dryRun).toBe(true);
    expect(data.summary.modify).toBe(2);
    expect(data.changes.map((change) => change.path)).toEqual(['lambdas/order-list/package.json', PKG]);
  });

  it.each([
    [['--path', 'a..b', '--value', '1'], 2, 'tramo vacío'],
    [['--path', '', '--value', '1'], 2, 'tramo vacío'],
    [['--path', '__proto__.x', '--value', '1'], 2, '__proto__'],
    [['--path', 'a'], 2, '--value'],
    [['--path', 'a', '--value', '1', '--delete'], 2, 'a la vez'],
    [['--value', '1'], 2, '--path'],
    [['--path', 'a', '--value', '1', '--only', 'todo'], 2, '--only'],
    [['--path', 'a', '--value', '1', '--filter', 'nada-*'], 1, 'No hay ningún package.json'],
  ])('rechaza %j', async (argv, code, message) => {
    const before = repo.read(PKG);
    const res = await run(...argv, '--write');
    expect(res.code).toBe(code);
    expect(res.stderr).toContain(message);
    expect(repo.read(PKG)).toBe(before);
  });
});

describe('helpers de set-package-field', () => {
  // Regresión: PowerShell 5.1 quita las comillas internas y el objeto llegaba como texto sin avisar.
  it('looksLikeBrokenJson detecta un objeto o lista JSON que llegó sin comillas', () => {
    expect(looksLikeBrokenJson('{node:>=22}')).toBe(true);
    expect(looksLikeBrokenJson('[a, b')).toBe(true);
    expect(looksLikeBrokenJson('{"node":">=22"}')).toBe(false);
    expect(looksLikeBrokenJson('>=22')).toBe(false);
    expect(looksLikeBrokenJson('tsc -p tsconfig.json')).toBe(false);
  });

  it('avisa si --value parece JSON roto y lo guarda como texto', async () => {
    const broken = await run('--path', 'engines', '--value', '{node:>=22}');
    expect(broken.code).toBe(0);
    expect(broken.stderr).toContain('no es JSON válido');
    expect(broken.stdout).toContain('"engines": "{node:>=22}"');

    const fine = await run('--path', 'engines', '--value', '{"node":">=22"}');
    expect(fine.stderr).toBe('');
    expect(fine.stdout).toContain('"node": ">=22"');
  });

  it('parseFieldPath parte por puntos y respeta el escape', () => {
    expect(parseFieldPath('scripts.build')).toEqual(['scripts', 'build']);
    expect(parseFieldPath('exports.\\./x.import')).toEqual(['exports', './x', 'import']);
  });

  it('parseFieldValue y detectIndent', () => {
    expect(parseFieldValue('{"a":1}')).toEqual({ a: 1 });
    expect(parseFieldValue('>=22')).toBe('>=22');
    expect(detectIndent('{\n\t"a": 1\n}')).toBe('\t');
    expect(detectIndent('{}')).toBe('  ');
  });

  it('editPackageJson devuelve undefined si no hay nada que cambiar', () => {
    expect(editPackageJson('{"a":{"b":1}}', 'x', ['a', 'b'], { kind: 'set', value: 1 })).toBeUndefined();
    expect(editPackageJson('{"a":{"b":1}}', 'x', ['a', 'c'], { kind: 'delete' })).toBeUndefined();
    expect(editPackageJson('{"a":{"b":1}}', 'x', ['a', 'b'], { kind: 'delete' })).toBe('{\n  "a": {}\n}');
  });
});
