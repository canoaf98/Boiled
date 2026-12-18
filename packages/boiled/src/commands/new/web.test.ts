import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

// Versiones "instaladas" en la raíz del monorepo de prueba.
const ROOT_VERSIONS = {
  react: '^19.3.1',
  'react-dom': '^19.3.1',
  '@types/react': '^19.3.4',
  '@types/react-dom': '^19.3.0',
  '@vitejs/plugin-react': '^6.3.1',
  vite: '^8.4.4',
};

const WEB_FILES = [
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'index.html',
  'src/main.tsx',
  'src/App.tsx',
  'src/App.test.tsx',
  'src/components/index.ts',
];

interface WebPackage {
  name: string;
  private: boolean;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['new', 'web', ...argv], { cwd: repo.root });

function rootPackage(devDependencies: Record<string, string>): string {
  return `${JSON.stringify({ name: 'temp', private: true, workspaces: ['webs/*'], devDependencies }, null, 2)}\n`;
}

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['uno'], files: { 'package.json': rootPackage(ROOT_VERSIONS) } });
});
afterEach(() => repo.cleanup());

describe('new web', () => {
  it('por defecto solo simula', async () => {
    const res = await run('tienda');
    expect(res.code).toBe(0);
    for (const file of WEB_FILES) expect(res.stdout).toContain(`+ crear     webs/tienda/${file}`);
    expect(res.stdout).toContain('dry-run');
    expect(res.stderr).toBe('');
    expect(repo.exists('webs/tienda')).toBe(false);
  });

  it('con --write crea una app de Vite + React completa', async () => {
    const res = await run('tienda', '--write');
    expect(res.code).toBe(0);
    for (const file of WEB_FILES) expect(repo.exists(`webs/tienda/${file}`), file).toBe(true);

    expect(repo.read('webs/tienda/index.html')).toContain('<script type="module" src="/src/main.tsx"></script>');
    expect(repo.read('webs/tienda/src/main.tsx')).toContain(`import { App } from './App.tsx';`);
    expect(repo.read('webs/tienda/src/App.tsx')).toContain('<h1>Tienda</h1>');
    expect(repo.read('webs/tienda/src/App.test.tsx')).toContain(`getByRole('heading', { name: 'Tienda' })`);
    expect(repo.read('webs/tienda/vite.config.ts')).toContain('plugins: [react()]');
    expect(JSON.parse(repo.read('webs/tienda/tsconfig.json'))).toEqual({
      extends: '../../tsconfig.base.json',
      // El último deja que el typecheck de la web conozca los matchers de DOM.
      include: ['src', 'vite.config.ts', '../../vitest.setup.ts'],
    });
    expect(res.stdout).toContain('yarn workspace @boiled/web-tienda dev');
  });

  it('el package.json lleva los scripts y las versiones de la raíz', async () => {
    await run('mi-tienda', '--write');
    const pkg = JSON.parse(repo.read('webs/mi-tienda/package.json')) as WebPackage;

    expect(pkg.name).toBe('@boiled/web-mi-tienda');
    expect(pkg.private).toBe(true);
    expect(Object.keys(pkg.scripts)).toEqual(['dev', 'build', 'preview', 'typecheck', 'test']);
    expect(pkg.scripts).toMatchObject({
      dev: 'vite',
      build: 'vite build',
      preview: 'vite preview',
      typecheck: 'tsc -p tsconfig.json --noEmit',
    });
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).toEqual(ROOT_VERSIONS);
  });

  it('avisa si a la raíz le falta alguna versión', async () => {
    repo.write('package.json', rootPackage({ react: '^19.3.1', 'react-dom': '^19.3.1' }));
    const res = await run('tienda', '--write');
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('vite');
    expect(res.stderr).toContain('declara @types/react, @types/react-dom, @vitejs/plugin-react, vite;');
    const pkg = JSON.parse(repo.read('webs/tienda/package.json')) as WebPackage;
    expect(pkg.devDependencies['vite']).toBe('*');
  });

  it('repetirlo no cambia nada (idempotente)', async () => {
    await run('tienda', '--write');
    const again = await run('tienda', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(again.stdout).not.toContain('Siguientes pasos');
  });

  it('no sobrescribe archivos existentes salvo con --force', async () => {
    await run('tienda', '--write');
    repo.write('webs/tienda/src/App.tsx', '// mi código\n');

    const blocked = await run('tienda', '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('--force');
    expect(repo.read('webs/tienda/src/App.tsx')).toBe('// mi código\n');

    expect((await run('tienda', '--write', '--force')).code).toBe(0);
    expect(repo.read('webs/tienda/src/App.tsx')).toContain('export function App()');
  });

  it('--json describe el plan', async () => {
    const res = await run('tienda', '--json');
    const data = res.json<{ dryRun: boolean; applied: boolean; summary: { create: number }; changes: { path: string }[] }>();
    expect(data.dryRun).toBe(true);
    expect(data.applied).toBe(false);
    expect(data.summary.create).toBe(data.changes.length);
    expect(data.changes.map((change) => change.path)).toEqual(
      expect.arrayContaining(WEB_FILES.map((file) => `webs/tienda/${file}`)),
    );
    expect(repo.exists('webs/tienda')).toBe(false);
  });

  it('respeta websDir de boiled.config.json y --root', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['uno'], config: { websDir: 'apps' } });
    const res = await runCommand(['new', 'web', 'panel', '--write', '--root', repo.root], { cwd: repo.path('lambdas') });
    expect(res.code).toBe(0);
    expect(repo.exists('apps/panel/src/main.tsx')).toBe(true);
    expect(repo.exists('webs')).toBe(false);
  });

  it.each(['MiTienda', 'mi_tienda', '../tienda', 'a/b', 'a\\b', '-x', '', 'dist', 'build', 'coverage', 'con', 'nul'])('rechaza el nombre %j', async (name) => {
    const res = await run(`--write`, '--', name);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
    expect(repo.exists('webs')).toBe(false);
  });

  it('sugiere el nombre en kebab-case', async () => {
    const res = await run('MiTienda');
    expect(res.stderr).toContain('mi-tienda');
  });

  it('falla sin nombre o con argumentos de más', async () => {
    expect((await run()).code).toBe(2);
    expect((await run('uno', 'dos')).code).toBe(2);
  });

  it('falla si --root no existe', async () => {
    const res = await run('tienda', '--write', '--root', 'no-existe');
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('--root');
  });
});
