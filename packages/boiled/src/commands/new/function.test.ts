import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['new', 'function', ...argv], { cwd: repo.root });

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['user-create'], web: true });
});
afterEach(() => repo.cleanup());

const BARREL = 'packages/shared/src/index.ts';

describe('new function', () => {
  it('por defecto solo simula: muestra los archivos y el diff del barril', async () => {
    const before = repo.read(BARREL);

    const res = await run('formatDate', '--in', 'shared');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('+ crear     packages/shared/src/formatDate.ts');
    expect(res.stdout).toContain('+ crear     packages/shared/src/formatDate.test.ts');
    expect(res.stdout).toContain(`~ modificar ${BARREL}`);
    expect(res.stdout).toContain(`+export { formatDate } from './formatDate.ts';`);
    expect(res.stdout).toContain('dry-run');
    expect(repo.exists('packages/shared/src/formatDate.ts')).toBe(false);
    expect(repo.read(BARREL)).toBe(before);
  });

  it('con --write crea la función, su prueba y el export en el barril', async () => {
    const before = repo.read(BARREL);

    const res = await run('formatDate', '--in', 'shared', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 2 creados, 1 modificado.');
    const source = repo.read('packages/shared/src/formatDate.ts');
    expect(source).toContain('export function formatDate(input: string): string {');
    expect(source).toContain('// TODO: escribe aquí la lógica.');
    const test = repo.read('packages/shared/src/formatDate.test.ts');
    expect(test).toContain(`import { formatDate } from './formatDate.ts';`);
    expect(test).toContain(`expect(formatDate('hola')).toBe('hola');`);
    expect(repo.read(BARREL)).toBe(`${before}export { formatDate } from './formatDate.ts';\n`);
  });

  it('es idempotente: la segunda vez no cambia nada ni duplica el export', async () => {
    await run('formatDate', '--in', 'shared', '--write');

    const again = await run('formatDate', '--in', 'shared', '--write');

    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(repo.read(BARREL).match(/formatDate/g)).toHaveLength(2);
  });

  it('si el barril ya exporta el módulo (con otro estilo), no lo toca', async () => {
    repo.write(BARREL, `export * from "./formatDate";\n`);

    const res = await run('formatDate', '--in', 'shared', '--write');

    expect(res.stdout).toContain('Hecho: 2 creados.');
    expect(repo.read(BARREL)).toBe(`export * from "./formatDate";\n`);
  });

  it('imita el estilo del barril: comillas y extensión', async () => {
    repo.write(BARREL, `export { a } from "./a.js";\nexport { b } from "./b.js";\n`);
    await run('formatDate', '--in', 'shared', '--write');
    expect(repo.read(BARREL)).toBe(
      `export { a } from "./a.js";\nexport { b } from "./b.js";\nexport { formatDate } from "./formatDate.js";\n`,
    );

    repo.write(BARREL, `export { a } from './a'`);
    await run('parseOrder', '--in', 'shared', '--write');
    expect(repo.read(BARREL)).toBe(`export { a } from './a'\nexport { parseOrder } from './parseOrder';\n`);
  });

  it('conserva CRLF en el barril', async () => {
    repo.write(BARREL, `export { a } from './a.ts';\r\nexport { b } from './b.ts';\r\n`);

    await run('formatDate', '--in', 'shared', '--write');

    expect(repo.read(BARREL)).toBe(
      `export { a } from './a.ts';\r\nexport { b } from './b.ts';\r\nexport { formatDate } from './formatDate.ts';\r\n`,
    );
  });

  it('acepta el paquete por nombre de paquete o por ruta', async () => {
    expect((await run('uno', '--in', '@boiled/shared', '--write')).code).toBe(0);
    expect((await run('dos', '--in', 'packages/shared/', '--write')).code).toBe(0);
    expect((await run('tres', '--in', '.\\packages\\shared', '--write')).code).toBe(0);

    for (const name of ['uno', 'dos', 'tres']) {
      expect(repo.exists(`packages/shared/src/${name}.ts`)).toBe(true);
      expect(repo.read(BARREL)).toContain(`export { ${name} } from './${name}.ts';`);
    }
  });

  it('en una lambda crea los archivos junto al handler y no toca su index.ts', async () => {
    const handler = repo.read('lambdas/user-create/index.ts');

    const res = await run('parseOrder', '--in', 'user-create', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 2 creados.');
    expect(repo.exists('lambdas/user-create/parseOrder.ts')).toBe(true);
    expect(repo.exists('lambdas/user-create/parseOrder.test.ts')).toBe(true);
    expect(repo.read('lambdas/user-create/index.ts')).toBe(handler);
  });

  it('en un paquete sin barril solo crea los dos archivos', async () => {
    repo.write('packages/utils/package.json', '{ "name": "@boiled/utils" }\n');

    const res = await run('slugify', '--in', 'utils', '--write');

    expect(res.stdout).toContain('Hecho: 2 creados.');
    expect(repo.exists('packages/utils/src/slugify.ts')).toBe(true);
    expect(repo.exists('packages/utils/src/index.ts')).toBe(false);
  });

  it('acepta un directorio cualquiera del monorepo y usa su barril si lo tiene', async () => {
    repo.write('packages/shared/src/text/index.ts', `export { trim } from './trim.ts';\n`);
    repo.write('packages/shared/src/dates/.gitkeep', '');

    expect((await run('slugify', '--in', 'packages/shared/src/text', '--write')).code).toBe(0);
    expect(repo.exists('packages/shared/src/text/slugify.ts')).toBe(true);
    expect(repo.read('packages/shared/src/text/index.ts')).toContain(`export { slugify } from './slugify.ts';`);

    expect((await run('addDays', '--in', 'packages/shared/src/dates', '--write')).code).toBe(0);
    expect(repo.exists('packages/shared/src/dates/addDays.test.ts')).toBe(true);
    expect(repo.exists('packages/shared/src/dates/index.ts')).toBe(false);
    // El barril del paquete no cambia: la función vive en un subdirectorio.
    expect(repo.read(BARREL)).not.toContain('addDays');
  });

  it('resuelve una ruta relativa al directorio actual', async () => {
    const res = await runCommand(['new', 'function', 'parseOrder', '--in', '.', '--write'], {
      cwd: repo.path('lambdas', 'user-create'),
    });

    expect(res.code).toBe(0);
    expect(repo.exists('lambdas/user-create/parseOrder.ts')).toBe(true);
    // "." es la lambda: su index.ts es el handler y no se toca.
    expect(repo.read('lambdas/user-create/index.ts')).not.toContain('parseOrder');
  });

  it('no sobrescribe una función existente salvo con --force', async () => {
    repo.write('packages/shared/src/formatDate.ts', '// mi código\n');
    const barrel = repo.read(BARREL);

    const blocked = await run('formatDate', '--in', 'shared', '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('--force');
    expect(repo.read('packages/shared/src/formatDate.ts')).toBe('// mi código\n');
    expect(repo.exists('packages/shared/src/formatDate.test.ts')).toBe(false);
    expect(repo.read(BARREL)).toBe(barrel);

    expect((await run('formatDate', '--in', 'shared', '--write', '--force')).code).toBe(0);
    expect(repo.read('packages/shared/src/formatDate.ts')).toContain('export function formatDate');
  });

  it('falla con una pista si el destino no existe', async () => {
    const res = await run('formatDate', '--in', 'no-existe', '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('No se encontró');
    expect(res.stderr).toContain('Pista: Disponibles:');
  });

  it.each(['../fuera', '..'])('no acepta un destino fuera del monorepo: %j', async (target) => {
    const res = await run('formatDate', `--in=${target}`, '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('No se encontró');
  });

  it('exige --in y el nombre', async () => {
    expect((await run('formatDate')).code).toBe(2);
    expect((await run('--in', 'shared')).code).toBe(2);
  });

  it.each(['FormatDate', 'format-date', 'index', 'class', '../x', 'a/b', '1a'])('rechaza el nombre %j', async (name) => {
    const barrel = repo.read(BARREL);

    const res = await run(name, '--in', 'shared', '--write');

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
    expect(repo.read(BARREL)).toBe(barrel);
  });

  it('--json describe el plan', async () => {
    const res = await run('formatDate', '--in', 'shared', '--json');
    const data = res.json<{ dryRun: boolean; summary: { create: number; modify: number }; changes: { path: string }[] }>();

    expect(data.dryRun).toBe(true);
    expect(data.summary).toMatchObject({ create: 2, modify: 1 });
    expect(data.changes.map((change) => change.path)).toEqual([
      'packages/shared/src/formatDate.ts',
      'packages/shared/src/formatDate.test.ts',
      BARREL,
    ]);
  });
});

describe('new function: nombres y destinos peligrosos', () => {
  it.each(['eval', 'arguments', 'con', 'nul'])('rechaza el nombre %j', async (name) => {
    const res = await run(name, '--in', 'shared', '--write');
    expect(res.code).toBe(2);
    expect(repo.exists(`packages/shared/src/${name}.ts`)).toBe(false);
  });

  it('no escribe a través de un enlace (junction) que apunta fuera del monorepo', async () => {
    const { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const outside = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'boiled-fuera-')));
    try {
      const external = path.join(outside, 'ext-lambda');
      cpSync(repo.path('lambdas/user-create'), external, { recursive: true });
      const before = readFileSync(path.join(external, 'index.ts'), 'utf8');
      symlinkSync(external, path.join(repo.root, 'lambdas', 'linked'), 'junction');

      for (const ref of ['lambdas/linked', path.join(repo.root, 'lambdas', 'linked')]) {
        const res = await run('viaLink', '--in', ref, '--write');
        expect(res.code).toBe(1);
        expect(res.stderr).toContain('enlace');
      }
      expect(readdirSync(external).sort()).toEqual(readdirSync(repo.path('lambdas/user-create')).sort());
      expect(readFileSync(path.join(external, 'index.ts'), 'utf8')).toBe(before);
    } finally {
      // Primero el enlace (sin seguirlo), luego la carpeta de fuera.
      rmSync(path.join(repo.root, 'lambdas', 'linked'), { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
