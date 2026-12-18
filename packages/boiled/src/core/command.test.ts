// Pruebas de command (createContext, finishPlan), help, project (ts-morph) y codemod.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, type TempMonorepo } from '../testing/index.ts';
import { loadCodemod } from './codemod.ts';
import { type CommandContext, type CommandDef, createContext, defineCommand } from './command.ts';
import { renderCommandHelp, renderGlobalHelp, renderGroupHelp } from './help.ts';
import { openTsProject, stageProjectChanges } from './project.ts';
import { resolveTargets } from './targets.ts';

let repo: TempMonorepo;
beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

const command: CommandDef = defineCommand({
  name: 'x demo',
  summary: 's',
  usage: 'x demo',
  writes: true,
  run: () => 0,
});

function context(argv: string[], cwd = repo.path('lambdas', 'user-create')) {
  const io = { out: '', err: '' };
  const ctx: CommandContext = createContext(command, argv, {
    cwd,
    stdout: (text) => (io.out += text),
    stderr: (text) => (io.err += text),
  });
  return { ctx, io };
}

describe('createContext y finishPlan', () => {
  it('workspace() encuentra la raíz desde un subdirectorio', () => {
    expect(context([]).ctx.workspace().root).toBe(repo.root);
  });

  it('defineCommand impide pisar opciones transversales', () => {
    expect(() =>
      defineCommand({ ...command, options: { write: { type: 'boolean', description: 'x' } } }),
    ).toThrowError(/transversal --write/);
  });

  it('sin --write solo simula', () => {
    const { ctx, io } = context([]);
    const plan = ctx.plan();
    plan.update('lambdas/user-create/index.ts', (text) => text.replace('lambda:', 'nombre:'));
    expect(ctx.finish(plan)).toBe(0);
    expect(io.out).toContain('~ modificar lambdas/user-create/index.ts');
    expect(io.out).toContain('Simulación (dry-run): 1 modificado. No se escribió nada.');
    expect(io.out).toContain('--write');
    expect(repo.read('lambdas/user-create/index.ts')).toContain('lambda:');
  });

  it('con --write aplica y la segunda vez no cambia nada (idempotencia)', () => {
    const run = () => {
      const { ctx, io } = context(['--write']);
      const plan = ctx.plan();
      plan.update('lambdas/user-create/index.ts', (text) => text.replace('lambda:', 'nombre:'));
      return { code: ctx.finish(plan), io };
    };
    expect(run().io.out).toContain('Hecho: 1 modificado.');
    expect(repo.read('lambdas/user-create/index.ts')).toContain('nombre:');
    expect(run().io.out).toContain('Sin cambios');
  });

  it('los conflictos fallan sin escribir, salvo con --force', () => {
    const attempt = (argv: string[]) => {
      const { ctx, io } = context(argv);
      const plan = ctx.plan();
      plan.create('lambdas/user-create/index.ts', 'otro\n');
      plan.create('lambdas/nueva/index.ts', 'nuevo\n');
      return { finish: () => ctx.finish(plan), io };
    };
    const blocked = attempt(['--write']);
    expect(blocked.finish).toThrowError(/ya existe/);
    expect(blocked.io.out).toContain('! conflicto lambdas/user-create/index.ts');
    expect(repo.exists('lambdas/nueva/index.ts')).toBe(false);

    expect(attempt(['--write', '--force']).finish()).toBe(0);
    expect(repo.read('lambdas/user-create/index.ts')).toBe('otro\n');
    expect(repo.exists('lambdas/nueva/index.ts')).toBe(true);
  });

  it('--json emite el plan y --summary quita los diffs', () => {
    const json = context(['--json']);
    const plan = json.ctx.plan();
    plan.create('nuevo.ts', 'x\n');
    json.ctx.finish(plan);
    expect(JSON.parse(json.io.out)).toMatchObject({
      dryRun: true,
      applied: false,
      summary: { create: 1 },
      changes: [{ kind: 'create', path: 'nuevo.ts' }],
    });

    const summary = context(['--summary']);
    const other = summary.ctx.plan();
    other.create('nuevo.ts', 'x\n');
    summary.ctx.finish(other);
    expect(summary.io.out).toContain('+ crear     nuevo.ts');
    expect(summary.io.out).not.toContain('@@');
  });
});

describe('help', () => {
  const commands: CommandDef[] = [
    defineCommand({
      name: 'new lambda',
      summary: 'Crea una lambda.',
      usage: 'new lambda <nombre>',
      positionals: [{ name: 'nombre', description: 'Nombre en kebab-case.' }],
      options: { fast: { type: 'boolean', description: 'Rápido.', short: 'f' } },
      examples: ['new lambda pagos --write'],
      writes: true,
      run: () => 0,
    }),
    defineCommand({ name: 'list', summary: 'Lista.', usage: 'list', writes: false, run: () => 0 }),
  ];

  it('ayuda global, de grupo y de comando', () => {
    const global = renderGlobalHelp(commands);
    expect(global).toContain('yarn boiled <comando>');
    expect(global).toContain('new lambda  Crea una lambda.');
    expect(global).toContain('--write');

    expect(renderGroupHelp('new', commands)).toContain('new lambda  Crea una lambda.');

    const own = renderCommandHelp(commands[0] as CommandDef);
    expect(own).toContain('yarn boiled new lambda <nombre>');
    expect(own).toContain('<nombre>  Nombre en kebab-case.');
    expect(own).toContain('-f, --fast');
    expect(own).toContain('yarn boiled new lambda pagos --write');
    expect(own).toContain('dry-run');
    expect(renderCommandHelp(commands[1] as CommandDef)).not.toContain('--write');
  });
});

describe('project (ts-morph)', () => {
  it('abre archivos, los modifica en memoria y los pasa al plan', () => {
    const plan = context([]).ctx.plan();
    const ts = openTsProject(plan, resolveTargets(repo.workspace, 'handlers'));
    expect(ts.sourceFiles).toHaveLength(3);
    expect(ts.sourceFiles.map(ts.relPath)[0]).toBe('lambdas/order-list/index.ts');

    for (const file of ts.sourceFiles.slice(0, 2)) {
      file.getVariableDeclarationOrThrow('handler').rename('main');
    }
    expect(ts.stage()).toEqual(['lambdas/order-list/index.ts', 'lambdas/user-create/index.ts']);
    expect(plan.summary().modify).toBe(2);
    expect(plan.read('lambdas/order-list/index.ts')).toContain('export const main = async (');
    // Nada se escribe hasta apply().
    expect(repo.read('lambdas/order-list/index.ts')).toContain('export const handler');
    // Repetir stage sin cambios nuevos es inocuo.
    expect(ts.stage()).toEqual([]);
  });

  it('conserva CRLF aunque ts-morph inserte LF', () => {
    const crlf = createTempMonorepo({ lambdas: ['uno'], eol: '\r\n' });
    try {
      const plan = context([], crlf.root).ctx.plan();
      const ts = openTsProject(plan, ['lambdas/uno/index.ts']);
      ts.sourceFiles[0]?.addImportDeclaration({ moduleSpecifier: 'node:path', defaultImport: 'path' });
      ts.stage();
      plan.apply();
      const text = crlf.read('lambdas/uno/index.ts');
      expect(text).toContain("import path from 'node:path';\r\n");
      expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    } finally {
      crlf.cleanup();
    }
  });

  it('ve cambios pendientes del plan y crea archivos nuevos', () => {
    const plan = context([]).ctx.plan();
    plan.update('lambdas/user-create/index.ts', (text) => text.replace('handler', 'entrada'));
    const ts = openTsProject(plan, ['lambdas/user-create/index.ts']);
    expect(ts.sourceFiles[0]?.getVariableDeclaration('entrada')).toBeDefined();

    const created = ts.project.createSourceFile(repo.path('lambdas/user-create/extra.ts'), 'export const x = 1;\n');
    expect(stageProjectChanges(plan, [created])).toEqual(['lambdas/user-create/extra.ts']);
    expect(plan.summary()).toMatchObject({ create: 1, modify: 1 });
    expect(() => openTsProject(plan, ['no-existe.ts'])).toThrowError(/no existe/);
  });
});

describe('codemod', () => {
  it('carga un script con función por defecto', async () => {
    repo.write('codemods/demo.ts', 'export default ({ sourceFiles }) => {\n  void sourceFiles.length;\n};\n');
    const codemod = await loadCodemod('codemods/demo.ts', repo.root);
    expect(typeof codemod).toBe('function');
  });

  it('explica los fallos', async () => {
    repo.write('codemods/sin-default.ts', 'export const x = 1;\n');
    await expect(loadCodemod('codemods/nope.ts', repo.root)).rejects.toThrowError(/No existe el script/);
    await expect(loadCodemod('codemods/sin-default.ts', repo.root)).rejects.toThrowError(/función por defecto/);
  });
});
