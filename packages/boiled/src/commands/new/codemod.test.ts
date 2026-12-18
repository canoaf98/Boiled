import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceAt } from '../../core/index.ts';
import { createTsProject, tsMorph } from '../../core/project.ts';
import exampleCodemod from '../../templates/codemod/example.ts';
import { customCodemodTemplate, readCodemodExample } from '../../templates/codemod/codemod.ts';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(argv, { cwd: repo.root });
const SCRIPT = 'codemods/add-cors-headers.ts';
const HANDLER = 'lambdas/user-create/index.ts';

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create'] });
});
afterEach(() => repo.cleanup());

describe('new codemod', () => {
  it('por defecto solo simula', async () => {
    const res = await run('new', 'codemod', 'add-cors-headers');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`+ crear     ${SCRIPT}`);
    expect(res.stdout).toContain('dry-run');
    expect(repo.exists(SCRIPT)).toBe(false);
  });

  it('con --write crea la plantilla comentada, y repetirlo no cambia nada', async () => {
    const res = await run('new', 'codemod', 'add-cors-headers', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Siguientes pasos');
    expect(res.stdout).toContain(`yarn boiled mod run --script ${SCRIPT}`);

    const text = repo.read(SCRIPT);
    expect(text.startsWith(`import type { Codemod } from '@boiled/cli';\n`)).toBe(true);
    expect(text).toContain('Codemod "add-cors-headers"');
    expect(text).toContain(`yarn boiled mod run --script ${SCRIPT} --write`);
    expect(text).toContain('export default codemod;');
    // No queda nada de la cabecera interna ni de los nombres de la plantilla.
    expect(text).not.toContain('PLANTILLA');
    expect(text).not.toContain('example-codemod');
    // El script solo importa tipos: funciona aunque no tenga ts-morph cerca.
    expect(text.match(/^import /gm)).toHaveLength(1);

    const again = await run('new', 'codemod', 'add-cors-headers', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
  });

  it('no sobrescribe un codemod existente salvo con --force', async () => {
    repo.write(SCRIPT, '// mi codemod\n');
    const blocked = await run('new', 'codemod', 'add-cors-headers', '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('--force');
    expect(repo.read(SCRIPT)).toBe('// mi codemod\n');

    expect((await run('new', 'codemod', 'add-cors-headers', '--write', '--force')).code).toBe(0);
    expect(repo.read(SCRIPT)).toContain('export default codemod;');
  });

  it('usa codemodsDir y scope de la configuración', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['user-create'], config: { codemodsDir: 'tools/mods', scope: '@acme' } });
    expect((await run('new', 'codemod', 'limpia', '--write')).code).toBe(0);

    const text = repo.read('tools/mods/limpia.ts');
    expect(text).toContain(`from '@acme/cli'`);
    expect(text).toContain('yarn boiled mod run --script tools/mods/limpia.ts');
  });

  it('--json produce JSON válido', async () => {
    const res = await run('new', 'codemod', 'add-cors-headers', '--json');
    const data = res.json<{ dryRun: boolean; changes: { kind: string; path: string }[] }>();
    expect(data.dryRun).toBe(true);
    expect(data.changes.map((change) => [change.kind, change.path])).toEqual([['create', SCRIPT]]);
  });

  it.each(['AddCors', '../fuera', 'a/b', 'con espacio', ''])('rechaza el nombre %j', async (name) => {
    const res = await run('new', 'codemod', name, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
    expect(repo.exists('codemods')).toBe(false);
  });

  it('lo generado funciona tal cual con "mod run": dry-run, --write e idempotencia', async () => {
    await run('new', 'codemod', 'add-cors-headers', '--write');
    const before = repo.read(HANDLER);

    const dry = await run('mod', 'run', '--script', SCRIPT);
    expect(dry.code).toBe(0);
    expect(dry.stderr).toBe('');
    expect(dry.stdout).toContain(`${HANDLER}: handler documentado`);
    expect(dry.stdout).toContain('+/** TODO: describe qué hace esta lambda. */');
    expect(repo.read(HANDLER)).toBe(before);

    const written = await run('mod', 'run', '--script', SCRIPT, '--write');
    expect(written.code).toBe(0);
    expect(written.stdout).toContain('2 modificados');
    expect(repo.read(HANDLER)).toContain(
      '/** TODO: describe qué hace esta lambda. */\nexport const handler = async (',
    );

    const again = await run('mod', 'run', '--script', SCRIPT, '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
  });
});

describe('plantilla de codemod', () => {
  it('la plantilla es código real: documenta constantes y funciones, y respeta lo ya documentado', () => {
    const project = createTsProject();
    const files = [
      project.createSourceFile('a.ts', 'export const handler = async () => 1;\n'),
      project.createSourceFile('b.ts', 'export async function handler() {\n  return 1;\n}\n'),
      project.createSourceFile('c.ts', '/** Ya explicado. */\nexport const handler = async () => 1;\n'),
      project.createSourceFile('d.ts', 'export const otraCosa = 1;\n'),
    ];
    const printed: string[] = [];
    const workspace = workspaceAt(repo.root);

    void exampleCodemod({
      project,
      sourceFiles: files,
      relPath: (file) => file.getBaseName(),
      workspace,
      plan: undefined as never,
      out: { json: false, color: false, print: (text = '') => printed.push(text), data: () => {}, warn: () => {}, error: () => {} },
      tsMorph,
      sourceFile: files[0] as (typeof files)[number],
      args: [],
      imports: undefined as never,
    });

    expect(files[0]?.getFullText()).toBe('/** TODO: describe qué hace esta lambda. */\nexport const handler = async () => 1;\n');
    expect(files[1]?.getFullText()).toContain('/** TODO: describe qué hace esta lambda. */\nexport async function handler()');
    expect(files[2]?.getFullText()).toBe('/** Ya explicado. */\nexport const handler = async () => 1;\n');
    expect(files[3]?.getFullText()).toBe('export const otraCosa = 1;\n');
    expect(printed).toEqual(['a.ts: handler documentado', 'b.ts: handler documentado']);
  });

  it('customCodemodTemplate sustituye nombre, ruta y scope', () => {
    const [file] = customCodemodTemplate({ ...repo.config, scope: '@x', codemodsDir: 'mods' }, 'mi-cambio');
    expect(file?.path).toBe('mods/mi-cambio.ts');
    expect(file?.content).toContain(`from '@x/cli'`);
    expect(file?.content).toContain('--script mods/mi-cambio.ts');
    expect(file?.content.endsWith('export default codemod;\n')).toBe(true);
    expect(readCodemodExample()).not.toContain('\r');
  });
});
