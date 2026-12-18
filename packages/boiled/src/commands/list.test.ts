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

  it('entiende los alias y el espacio de nombres de los imports', async () => {
    const alias = "import { it as caso, test as prueba, describe as grupo } from 'vitest';\ngrupo('x', () => { caso('uno', () => {}); prueba.each([1])('dos', () => {}); });";
    const namespace = "import * as v from 'vitest';\nv.describe('x', () => { v.it('uno', () => {}); v.test.skip('dos', () => {}); v.expect(1).toBe(1); });";
    expect(await countTests([alias, namespace])).toEqual([2, 2]);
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

  it('detecta las lambdas sin archivo de pruebas y las que no tienen ningún it/test', async () => {
    rmSync(repo.path('lambdas/user-create/index.test.ts'));
    repo.write('lambdas/user-delete/index.test.ts', "import { describe } from 'vitest';\ndescribe('nada', () => {});\n");
    repo.write(
      'lambdas/order-list/index.test.ts',
      "import { it, test } from 'vitest';\nit('a', () => {});\ntest('b', () => {});\nit.todo('c');\n",
    );

    const res = await run('list', 'lambdas');
    expect(res.stdout).toMatch(/^order-list\s+lambdas\/order-list\s+3 pruebas$/m);
    expect(res.stdout).toMatch(/^user-create\s+.*sin pruebas \(falta index\.test\.ts\)$/m);
    expect(res.stdout).toMatch(/^user-delete\s+.*sin pruebas \(index\.test\.ts sin ningún it\/test\)$/m);
    expect(res.stdout).toContain('3 lambdas, 3 pruebas, 2 sin pruebas.');

    const json = (await run('list', 'lambdas', '--json')).json<LambdaRow[]>();
    expect(json.map((lambda) => [lambda.name, lambda.hasTest, lambda.tests])).toEqual([
      ['order-list', true, 3],
      ['user-create', false, 0],
      ['user-delete', true, 0],
    ]);
  });

  it('"vacío" solo se dice de un index.test.ts sin contenido', async () => {
    repo.write('lambdas/user-create/index.test.ts', '\n  \n');
    const res = await run('list', 'lambdas');
    expect(res.stdout).toMatch(/^user-create\s+.*sin pruebas \(index\.test\.ts vacío\)$/m);
    expect(res.stdout).toContain('3 lambdas, 2 pruebas, 1 sin pruebas.');
  });

  it('cuenta las pruebas escritas con un alias de it/test', async () => {
    repo.write(
      'lambdas/user-create/index.test.ts',
      "import { describe, it as caso, test as prueba } from 'vitest';\ndescribe('alias', () => {\n  caso('uno', () => {});\n  prueba.skip('dos', () => {});\n});\n",
    );
    const res = await run('list', 'lambdas', '--filter', 'user-create');
    expect(res.stdout).toMatch(/^user-create\s+lambdas\/user-create\s+2 pruebas$/m);
    expect(res.stdout).toContain('1 lambda, 2 pruebas, todas con pruebas.');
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

describe('regresiones de list', () => {
  it('list components y list webs ven los componentes creados con new component --dir', async () => {
    const created = await run('new', 'component', 'Wid', '--web', 'admin', '--dir', 'src/widgets', '--write');
    expect(created.code).toBe(0);
    // Archivos sueltos fuera de componentsDir que NO son componentes generados.
    repo.write('webs/admin/src/pages/Home.tsx', 'export function Home() { return null; }\n');

    const components = (await run('list', 'components', '--json')).json<ComponentRow[]>();
    expect(components.map((component) => component.name)).toEqual(['Hello', 'UserCard', 'Wid']);
    expect(components.at(-1)).toEqual({
      name: 'Wid',
      web: 'admin',
      file: 'webs/admin/src/widgets/Wid/Wid.tsx',
      testFile: 'webs/admin/src/widgets/Wid/Wid.test.tsx',
    });
    expect((await run('list', 'webs')).stdout).toMatch(/^admin\s+\S+\s+webs\/admin\s+3$/m);
    expect((await run('list', 'components', '--filter', 'widgets')).stdout).toContain('1 componente.');
  });

  it('--filter acepta la barra final, ./, las barras de Windows y la ruta absoluta', async () => {
    const forms = [
      'lambdas/user-create',
      './lambdas/user-create',
      'lambdas/user-create/',
      './lambdas/user-create/',
      '.\\lambdas\\user-create\\',
      repo.path('lambdas/user-create'),
      `${repo.path('lambdas/user-create')}\\`,
    ];
    for (const form of forms) {
      const res = await run('list', 'lambdas', '--filter', form);
      expect(res.stdout, form).toContain('1 lambda, 1 prueba, todas con pruebas.');
      expect(res.stderr, form).toBe('');
    }
    const found = await run('find', 'text', 'jsonResponse', '--filter', 'lambdas/user-create/', '--target', 'handlers');
    expect(found.stdout).toContain('en 1 archivo.');
    const added = await run('mod', 'add-test', '--name', 'nueva prueba', '--filter', './lambdas/user-create/');
    expect(added.code).toBe(0);
    expect(added.stdout).toContain('~ modificar lambdas/user-create/index.test.ts');
  });

  it('avisa por stderr de un --filter que no coincide con nada', async () => {
    const res = await run('list', 'lambdas', '--filter', 'nada-*', '--filter', 'user-*');
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('Aviso: --filter "nada-*" no coincide con ningún archivo del monorepo.');
    expect(res.stderr).not.toContain('"user-*"');
    expect(res.stdout).toContain('2 lambdas');

    // Con --json el aviso va por stderr y stdout sigue siendo JSON limpio.
    const json = await run('find', 'text', 'handler', '--filter', 'nada-*', '--json');
    expect(json.json()).toEqual([]);
    expect(json.stderr).toContain('Aviso: --filter "nada-*"');
    // Un filtro que solo excluye no avisa.
    expect((await run('list', 'lambdas', '--filter', '!nada-*')).stderr).toBe('');
  });
});

describe('list con un --root equivocado', () => {
  it('falla en vez de decir "0 lambdas"', async () => {
    const res = await runCommand(['list', 'lambdas', '--root', '.'], { cwd: repo.path('lambdas', 'user-create') });
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('no hay lerna.json');
    expect(res.stdout).toBe('');

    const ok = await runCommand(['list', 'lambdas', '--root', '../..'], { cwd: repo.path('lambdas', 'user-create') });
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain('3 lambdas');
  });

  it('las pistas se pueden copiar: llevan "yarn boiled"', async () => {
    const res = await run('list');
    expect(res.stdout).toContain('Detalle: yarn boiled list lambdas');
  });
});
