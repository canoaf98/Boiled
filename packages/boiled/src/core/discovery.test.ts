// Pruebas de discovery y targets sobre un monorepo temporal real.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, type TempMonorepo } from '../testing/index.ts';
import { createContext, defineCommand } from './command.ts';
import {
  discoverComponents,
  discoverLambdas,
  discoverPackages,
  discoverUnits,
  discoverWebs,
  findUnit,
} from './discovery.ts';
import type { UserError } from './errors.ts';
import { globFiles, parseTargetKind, resolveTargets, targetOption, targetsFromContext } from './targets.ts';

let repo: TempMonorepo;
beforeEach(() => {
  repo = createTempMonorepo({
    lambdas: ['order-list', 'user-create', 'user-delete'],
    web: { name: 'admin', components: ['Hello', { name: 'UserCard', props: 'name:string,age?:number' }] },
  });
});
afterEach(() => repo.cleanup());

describe('discovery', () => {
  it('lista lambdas ordenadas con sus rutas', () => {
    const lambdas = discoverLambdas(repo.workspace);
    expect(lambdas.map((lambda) => lambda.name)).toEqual(['order-list', 'user-create', 'user-delete']);
    expect(lambdas[1]).toMatchObject({
      kind: 'lambda',
      packageName: '@boiled/lambda-user-create',
      relDir: 'lambdas/user-create',
      handlerPath: 'lambdas/user-create/index.ts',
      testPath: 'lambdas/user-create/index.test.ts',
      hasTest: true,
    });
  });

  it('ignora carpetas sin handler y detecta pruebas que faltan', () => {
    repo.write('lambdas/sin-handler/README.md', 'nada');
    repo.write('lambdas/sin-test/index.ts', 'export const handler = async () => ({});\n');
    const lambdas = discoverLambdas(repo.workspace);
    expect(lambdas.map((lambda) => lambda.name)).not.toContain('sin-handler');
    expect(lambdas.find((lambda) => lambda.name === 'sin-test')?.hasTest).toBe(false);
  });

  it('aplica --filter por nombre, ruta o archivo', () => {
    const names = (filter: string[]) => discoverLambdas(repo.workspace, { filter }).map((l) => l.name);
    expect(names(['user-*'])).toEqual(['user-create', 'user-delete']);
    expect(names(['lambdas/order-*'])).toEqual(['order-list']);
    expect(names(['!user-*'])).toEqual(['order-list']);
    expect(names(['webs/**'])).toEqual([]);
  });

  it('lista webs, paquetes, unidades y componentes', () => {
    expect(discoverWebs(repo.workspace)).toMatchObject([
      { name: 'admin', packageName: '@boiled/web-admin', componentsDir: 'webs/admin/src/components' },
    ]);
    expect(discoverPackages(repo.workspace).map((pkg) => pkg.packageName)).toEqual(['@boiled/shared']);
    expect(discoverUnits(repo.workspace)).toHaveLength(5);
    expect(discoverComponents(repo.workspace)).toEqual([
      {
        name: 'Hello',
        web: 'admin',
        file: 'webs/admin/src/components/Hello/Hello.tsx',
        testFile: 'webs/admin/src/components/Hello/Hello.test.tsx',
      },
      {
        name: 'UserCard',
        web: 'admin',
        file: 'webs/admin/src/components/UserCard/UserCard.tsx',
        testFile: 'webs/admin/src/components/UserCard/UserCard.test.tsx',
      },
    ]);
    expect(discoverComponents(repo.workspace, { web: 'otra' })).toEqual([]);
    expect(discoverComponents(repo.workspace, { filter: ['UserCard'] })).toHaveLength(1);
  });

  it('un componente en index.tsx toma el nombre de su carpeta', () => {
    repo.write('webs/admin/src/components/Menu/index.tsx', 'export function Menu() { return null; }\n');
    const menu = discoverComponents(repo.workspace).find((component) => component.name === 'Menu');
    expect(menu).toMatchObject({ file: 'webs/admin/src/components/Menu/index.tsx', testFile: undefined });
  });

  it('findUnit busca por carpeta, paquete o ruta y explica los fallos', () => {
    expect(findUnit(repo.workspace, 'shared').relDir).toBe('packages/shared');
    expect(findUnit(repo.workspace, '@boiled/shared').kind).toBe('package');
    expect(findUnit(repo.workspace, 'lambdas/user-create/').name).toBe('user-create');
    expect(() => findUnit(repo.workspace, 'admin', ['package'])).toThrowError(/No se encontró el paquete "admin"/);
    try {
      findUnit(repo.workspace, 'nope', ['web']);
      expect.unreachable();
    } catch (error) {
      expect((error as UserError).hint).toBe('Disponibles: admin.');
    }
  });
});

describe('targets', () => {
  it('resuelve cada conjunto de archivos', () => {
    const ws = repo.workspace;
    expect(resolveTargets(ws, 'handlers')).toEqual([
      'lambdas/order-list/index.ts',
      'lambdas/user-create/index.ts',
      'lambdas/user-delete/index.ts',
    ]);
    expect(resolveTargets(ws, 'tests', { filter: ['user-create'] })).toEqual(['lambdas/user-create/index.test.ts']);
    expect(resolveTargets(ws, 'lambdas')).toHaveLength(6);
    expect(resolveTargets(ws, 'packages')).toEqual(['packages/shared/src/index.ts']);
    expect(resolveTargets(ws, 'webs')).toContain('webs/admin/src/App.tsx');
    expect(resolveTargets(ws, 'webs')).not.toContain('webs/admin/src/vite-env.d.ts');
    expect(resolveTargets(ws, 'sources').length).toBe(
      resolveTargets(ws, 'lambdas').length + resolveTargets(ws, 'webs').length + 1,
    );
    expect(resolveTargets(ws, 'package-json')).toEqual([
      'lambdas/order-list/package.json',
      'lambdas/user-create/package.json',
      'lambdas/user-delete/package.json',
      'webs/admin/package.json',
      'packages/shared/package.json',
    ]);
  });

  it('respeta config.exclude y nunca entra en node_modules', () => {
    repo.write('lambdas/user-create/node_modules/x/index.ts', 'export {};\n');
    expect(resolveTargets(repo.workspace, 'lambdas').some((file) => file.includes('node_modules'))).toBe(false);

    const excluded = createTempMonorepo({ lambdas: ['a', 'b'], config: { exclude: ['lambdas/b/**'] } });
    try {
      expect(resolveTargets(excluded.workspace, 'handlers')).toEqual(['lambdas/a/index.ts']);
      expect(resolveTargets(excluded.workspace, 'sources')).not.toContain('lambdas/b/index.ts');
      expect(resolveTargets(excluded.workspace, 'package-json')).not.toContain('lambdas/b/package.json');
    } finally {
      excluded.cleanup();
    }
  });

  it('globFiles busca cualquier patrón y aplica el filtro', () => {
    expect(globFiles(repo.workspace, ['**/package.json'], { filter: ['webs/*'] })).toEqual([
      'webs/admin/package.json',
    ]);
  });

  it('parseTargetKind, targetOption y targetsFromContext', () => {
    expect(parseTargetKind('tests')).toBe('tests');
    expect(() => parseTargetKind('todo')).toThrowError(/--target "todo" no es válido/);
    const command = defineCommand({
      name: 'x demo',
      summary: 's',
      usage: 'x demo',
      options: { target: targetOption('handlers') },
      writes: true,
      run: () => 0,
    });
    const byDefault = createContext(command, ['--filter', 'order-*'], { cwd: repo.root });
    expect(targetsFromContext(byDefault, 'tests')).toEqual(['lambdas/order-list/index.ts']);
    const explicit = createContext(command, ['--target', 'tests', '--filter', 'order-*'], { cwd: repo.root });
    expect(targetsFromContext(explicit, 'handlers')).toEqual(['lambdas/order-list/index.test.ts']);
  });
});
