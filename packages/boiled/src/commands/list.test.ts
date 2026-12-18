import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../testing/index.ts';
import { countTests, type ComponentRow, type LambdaRow, type PackageRow, type WebRow } from './list.ts';

let repo: TempMonorepo;
beforeEach(() => {
  repo = createTempMonorepo({
    lambdas: ['order-list', 'user-create', 'user-delete'],
    web: { components: ['Hello', 'UserCard'] },
  });
});
afterEach(() => repo.cleanup());

const run = (...argv: string[]) => runCommand(argv, { cwd: repo.root });

describe('countTests', () => {
  it('cuenta it y test con sus variantes, sin contar comentarios ni describe', async () => {
    const text = [
      "describe('x', () => {",
      "  it('uno', () => {});",
      "  test('dos', () => {});",
      "  it.skip('tres', () => {});",
      "  test.only('cuatro', () => {});",
      "  it.each([1, 2])('cinco %i', () => {});",
      "  // it('comentada', () => {});",
      "  const texto = \"it('en una cadena')\";",
      '  submit();',
      '});',
    ].join('\n');
    expect(await countTests([text, '', 'export const it = 1;'])).toEqual([5, 0, 0]);
  });
});

describe('list lambdas', () => {
  it('muestra una tabla con las pruebas de cada lambda', async () => {
    const res = await run('list', 'lambdas');
    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(res.stdout).toMatch(/^LAMBDA\s+RUTA\s+PRUEBAS$/m);
    expect(res.stdout).toMatch(/^user-create\s+lambdas\/user-create\s+1 prueba$/m);
    expect(res.stdout).toContain('3 lambdas, 3 pruebas, todas con pruebas.');
    expect(res.stdout).not.toContain('\\');
  });

  it('detecta las lambdas sin archivo de pruebas y las que lo tienen vacío', async () => {
    rmSync(repo.path('lambdas/user-create/index.test.ts'));
    repo.write('lambdas/user-delete/index.test.ts', "import { describe } from 'vitest';\ndescribe('nada', () => {});\n");
    repo.write(
      'lambdas/order-list/index.test.ts',
      "import { it, test } from 'vitest';\nit('a', () => {});\ntest('b', () => {});\nit.todo('c');\n",
    );

    const res = await run('list', 'lambdas');
    expect(res.stdout).toMatch(/^order-list\s+lambdas\/order-list\s+3 pruebas$/m);
    expect(res.stdout).toMatch(/^user-create\s+.*sin pruebas \(falta index\.test\.ts\)$/m);
    expect(res.stdout).toMatch(/^user-delete\s+.*sin pruebas \(index\.test\.ts vacío\)$/m);
    expect(res.stdout).toContain('3 lambdas, 3 pruebas, 2 sin pruebas.');

    const json = (await run('list', 'lambdas', '--json')).json<LambdaRow[]>();
    expect(json.map((lambda) => [lambda.name, lambda.hasTest, lambda.tests])).toEqual([
      ['order-list', true, 3],
      ['user-create', false, 0],
      ['user-delete', true, 0],
    ]);
  });

  it('--filter acota y --json da la lista completa de campos', async () => {
    const res = await run('list', 'lambdas', '--filter', 'user-*', '--json');
    expect(res.code).toBe(0);
    const json = res.json<LambdaRow[]>();
    expect(json.map((lambda) => lambda.name)).toEqual(['user-create', 'user-delete']);
    expect(json[0]).toEqual({
      name: 'user-create',
      packageName: '@boiled/lambda-user-create',
      dir: 'lambdas/user-create',
      handler: 'lambdas/user-create/index.ts',
      test: 'lambdas/user-create/index.test.ts',
      hasTest: true,
      tests: 1,
    });
  });

  it('sin coincidencias no falla: dice que hay 0', async () => {
    const res = await run('list', 'lambdas', '--filter', 'nada-*');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('0 lambdas');
    expect((await run('list', 'lambdas', '--filter', 'nada-*', '--json')).json()).toEqual([]);
  });

  it('entiende archivos con CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['pagos'], eol: '\r\n' });
    const res = await run('list', 'lambdas');
    expect(res.stdout).toMatch(/^pagos\s+lambdas\/pagos\s+1 prueba$/m);
  });

  it('respeta los nombres de directorio y archivo de la configuración', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['pagos'], config: { lambdasDir: 'functions', testFile: 'handler.test.ts' } });
    const json = (await run('list', 'lambdas', '--json')).json<LambdaRow[]>();
    expect(json[0]?.test).toBe('functions/pagos/handler.test.ts');
    expect(json[0]?.tests).toBe(1);
  });
});

describe('list webs, components y packages', () => {
  it('lista las webs con su número de componentes', async () => {
    const res = await run('list', 'webs');
    expect(res.stdout).toMatch(/^admin\s+@boiled\/web-admin\s+webs\/admin\s+2$/m);
    expect(res.stdout).toContain('1 web.');
    expect((await run('list', 'webs', '--json')).json<WebRow[]>()).toEqual([
      { name: 'admin', packageName: '@boiled/web-admin', dir: 'webs/admin', components: 2 },
    ]);
  });

  it('lista los componentes y avisa de los que no tienen prueba', async () => {
    rmSync(repo.path('webs/admin/src/components/UserCard/UserCard.test.tsx'));
    const res = await run('list', 'components');
    expect(res.stdout).toMatch(/^Hello\s+admin\s+webs\/admin\/src\/components\/Hello\/Hello\.tsx\s+con prueba$/m);
    expect(res.stdout).toMatch(/^UserCard\s+admin\s+.*sin prueba$/m);
    expect(res.stdout).toContain('2 componentes, 1 sin prueba.');

    const json = (await run('list', 'components', '--json', '--filter', 'User*')).json<ComponentRow[]>();
    expect(json).toEqual([
      { name: 'UserCard', web: 'admin', file: 'webs/admin/src/components/UserCard/UserCard.tsx' },
    ]);
  });

  it('lista los paquetes', async () => {
    const res = await run('list', 'packages');
    expect(res.stdout).toMatch(/^shared\s+@boiled\/shared\s+packages\/shared$/m);
    expect(res.stdout).toContain('1 paquete.');
    expect((await run('list', 'packages', '--json')).json<PackageRow[]>()).toEqual([
      { name: 'shared', packageName: '@boiled/shared', dir: 'packages/shared' },
    ]);
  });
});

describe('list (resumen)', () => {
  it('sin argumento resume todo y nombra las lambdas sin pruebas', async () => {
    rmSync(repo.path('lambdas/user-delete/index.test.ts'));
    const res = await run('list');
    expect(res.code).toBe(0);
    expect(res.stdout).toMatch(/^Lambdas\s+3\s+2 pruebas, 1 sin pruebas$/m);
    expect(res.stdout).toMatch(/^Webs\s+1\s+admin$/m);
    expect(res.stdout).toMatch(/^Componentes\s+2$/m);
    expect(res.stdout).toMatch(/^Paquetes\s+1\s+shared$/m);
    expect(res.stdout).toContain('Lambdas sin pruebas:\n  lambdas/user-delete\n');
  });

  it('--json agrupa las cuatro listas', async () => {
    const json = (await run('list', '--json')).json<Record<string, unknown[]>>();
    expect(Object.keys(json)).toEqual(['lambdas', 'webs', 'components', 'packages']);
    expect(json['lambdas']).toHaveLength(3);
    expect(json['components']).toHaveLength(2);
  });

  it('no escribe nada en el monorepo', async () => {
    const before = repo.read('lambdas/user-create/index.ts');
    await run('list', '--write');
    expect(repo.read('lambdas/user-create/index.ts')).toBe(before);
    expect(repo.exists('lambdas/user-create/index.test.ts')).toBe(true);
  });
});

describe('list: entradas inválidas', () => {
  it('rechaza un tipo desconocido', async () => {
    const res = await run('list', 'cosas');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('"cosas" no es válido');
  });

  it('rechaza argumentos de más', async () => {
    const res = await run('list', 'lambdas', 'webs');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Sobran argumentos');
  });

  it('falla fuera de un monorepo', async () => {
    const res = await run('list', '--root', repo.path('no-existe'));
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('--root');
  });
});

describe('list con 200 lambdas', () => {
  it('cuenta las pruebas de todas en poco tiempo', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: 200 });
    const started = performance.now();
    const json = (await run('list', 'lambdas', '--json')).json<LambdaRow[]>();
    expect(json).toHaveLength(200);
    expect(json.every((lambda) => lambda.tests === 1)).toBe(true);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 30_000);
});
