import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', 'run', ...argv], { cwd: repo.root });
const HANDLER = 'lambdas/user-create/index.ts';

// Renombra `event` a `evento` en el handler. Si ya se llama así, no hace nada.
const RENAME = `import type { Codemod } from '@boiled/cli';

const codemod: Codemod = ({ sourceFiles, tsMorph }) => {
  for (const file of sourceFiles) {
    for (const parameter of file.getDescendantsOfKind(tsMorph.SyntaxKind.Parameter)) {
      if (parameter.getName() === 'event') parameter.rename('evento');
    }
  }
};

export default codemod;
`;

// Falla (a medias, después de tocar el archivo) en las lambdas "order-*".
const FAILS_ON_ORDER = `export default ({ sourceFiles, relPath }) => {
  for (const file of sourceFiles) {
    file.insertStatements(0, '// revisado');
    if (relPath(file).includes('order-')) throw new Error('no me gusta este archivo');
  }
};
`;

beforeEach(() => {
  repo = createTempMonorepo({
    lambdas: ['order-list', 'user-create', 'user-delete'],
    files: { 'codemods/rename.ts': RENAME, 'codemods/fails.ts': FAILS_ON_ORDER },
  });
});
afterEach(() => repo.cleanup());

describe('mod run', () => {
  it('por defecto solo simula y enseña el diff', async () => {
    const before = repo.read(HANDLER);
    const res = await run('--script', 'codemods/rename.ts');

    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(res.stdout).toContain(`~ modificar ${HANDLER}`);
    expect(res.stdout).toContain('+  evento: APIGatewayProxyEvent,');
    expect(res.stdout).toContain('dry-run');
    expect(repo.read(HANDLER)).toBe(before);
  });

  it('con --write aplica el codemod a los handlers y es idempotente', async () => {
    const res = await run('--script', 'codemods/rename.ts', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('3 modificados');
    expect(repo.read(HANDLER)).toContain('path: evento.path');
    expect(repo.read(HANDLER)).not.toMatch(/\bevent\b/);
    // Por defecto solo los handlers: las pruebas no se tocan.
    const again = await run('--script', 'codemods/rename.ts', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
  });

  it('--filter y --target eligen los archivos', async () => {
    await run('--script', 'codemods/rename.ts', '--filter', 'user-create', '--write');
    expect(repo.read(HANDLER)).toContain('evento');
    expect(repo.read('lambdas/user-delete/index.ts')).not.toContain('evento');

    repo.write(
      'codemods/mark.ts',
      `export default ({ sourceFiles }) => {
  for (const file of sourceFiles) {
    if (!file.getFullText().startsWith('// revisado')) file.insertStatements(0, '// revisado');
  }
};
`,
    );
    const res = await run('--script', 'codemods/mark.ts', '--target', 'tests', '--filter', 'order-*', '--write');
    expect(res.stdout).toContain('1 modificado');
    expect(repo.read('lambdas/order-list/index.test.ts').startsWith('// revisado\n')).toBe(true);
    expect(repo.read('lambdas/order-list/index.ts')).not.toContain('// revisado');
  });

  it('llama al codemod una vez por archivo y le pasa --arg, sourceFile y los helpers', async () => {
    repo.write(
      'codemods/inspect.ts',
      `let llamadas = 0;
export default async ({ sourceFiles, sourceFile, relPath, args, out, workspace, project, plan }) => {
  llamadas += 1;
  await Promise.resolve();
  out.print([llamadas, sourceFiles.length, relPath(sourceFile), args.join('+'), workspace.config.handlerExport,
    project.getSourceFiles().length, typeof plan.read].join(' | '));
};
`,
    );
    const res = await run('--script', 'codemods/inspect.ts', '--arg', 'uno', '--arg', 'dos');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('1 | 1 | lambdas/order-list/index.ts | uno+dos | handler | 3 | function');
    expect(res.stdout).toContain('3 | 1 | lambdas/user-delete/index.ts | uno+dos | handler | 3 | function');
    expect(res.stdout).toContain('Sin cambios');
  });

  it('un fallo del script se informa por archivo y no aborta el resto', async () => {
    const order = repo.read('lambdas/order-list/index.ts');
    const res = await run('--script', 'codemods/fails.ts', '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('Error en lambdas/order-list/index.ts: no me gusta este archivo');
    expect(res.stderr).toContain('falló en 1 archivo de 3');
    expect(res.stdout).toContain('2 modificados');
    // El archivo que falló queda intacto, aunque el script lo tocó antes de fallar.
    expect(repo.read('lambdas/order-list/index.ts')).toBe(order);
    expect(repo.read(HANDLER).startsWith('// revisado\n')).toBe(true);
    expect(repo.read('lambdas/user-delete/index.ts').startsWith('// revisado\n')).toBe(true);
  });

  it('sin --write un script que falla tampoco escribe, y --json lista los errores', async () => {
    const before = repo.read(HANDLER);
    const res = await run('--script', 'codemods/fails.ts', '--json');
    const data = res.json<{
      dryRun: boolean;
      errors: { file: string; message: string }[];
      changes: { path: string }[];
    }>();

    expect(res.code).toBe(1);
    expect(data.dryRun).toBe(true);
    expect(data.errors).toEqual([{ file: 'lambdas/order-list/index.ts', message: 'no me gusta este archivo' }]);
    expect(data.changes.map((change) => change.path)).toEqual([HANDLER, 'lambdas/user-delete/index.ts']);
    expect(repo.read(HANDLER)).toBe(before);
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['user-create'], eol: '\r\n', files: { 'codemods/rename.ts': RENAME } });
    expect((await run('--script', 'codemods/rename.ts', '--write')).code).toBe(0);

    const text = repo.read(HANDLER);
    expect(text).toContain('evento: APIGatewayProxyEvent,\r\n');
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('la ruta del script vale desde un subdirectorio (relativa a la raíz) o absoluta', async () => {
    const fromSubdir = await runCommand(['mod', 'run', '--script', 'codemods/rename.ts'], {
      cwd: repo.path('lambdas/user-create'),
    });
    expect(fromSubdir.code).toBe(0);
    expect(fromSubdir.stdout).toContain('3 modificados');

    const absolute = await run('--script', repo.path('codemods/rename.ts'));
    expect(absolute.code).toBe(0);
  });

  it.each([
    [['--script', 'codemods/no-existe.ts'], 1, 'No existe el script'],
    [['--script', 'codemods/rename.ts', '--filter', 'nada-*'], 1, 'No hay ningún archivo objetivo'],
    [['--script', 'codemods/rename.ts', '--target', 'todo'], 2, '--target'],
    [[], 2, '--script'],
  ])('rechaza %j', async (argv, code, message) => {
    const before = repo.read(HANDLER);
    const res = await run(...argv, '--write');
    expect(res.code).toBe(code);
    expect(res.stderr).toContain(message);
    expect(repo.read(HANDLER)).toBe(before);
  });

  it('rechaza un script sin función por defecto o que no carga', async () => {
    repo.write('codemods/sin-default.ts', 'export const x = 1;\n');
    const noDefault = await run('--script', 'codemods/sin-default.ts', '--write');
    expect(noDefault.code).toBe(1);
    expect(noDefault.stderr).toContain('debe exportar una función por defecto');

    repo.write('codemods/roto.ts', `throw new Error('explota al cargar');\n`);
    const broken = await run('--script', 'codemods/roto.ts', '--write');
    expect(broken.code).toBe(1);
    expect(broken.stderr).toContain('No se pudo cargar el codemod');
  });
});

describe('mod run: lo que recibe el codemod', () => {
  it('un rename nunca sale de los archivos objetivo (ni siguiendo imports relativos)', async () => {
    // El handler importa `saludo` de un archivo vecino que NO es objetivo (--target handlers).
    repo.write('lambdas/user-create/saludo.ts', 'export function saludo(): string {\n  return "hola";\n}\n');
    repo.write(
      HANDLER,
      `import { saludo } from './saludo.ts';\n\nexport const handler = async () => ({ statusCode: 200, body: saludo() });\n`,
    );
    repo.write(
      'codemods/rename-import.ts',
      `export default ({ sourceFile }) => {
  for (const spec of sourceFile.getImportDeclarations().flatMap((decl) => decl.getNamedImports())) {
    if (spec.getName() === 'saludo') spec.getNameNode().rename('saludar');
  }
};
`,
    );

    const res = await run('--script', 'codemods/rename-import.ts', '--write');

    expect(res.code).toBe(0);
    // El archivo vecino sigue intacto: el proyecto solo resuelve archivos cargados.
    expect(repo.read('lambdas/user-create/saludo.ts')).toContain('export function saludo()');
    expect(res.stdout).toContain('Hecho: 1 modificado.');
  });

  it('recibe sourceFile, args e imports (las ayudas de imports de core)', async () => {
    repo.write(
      'codemods/with-api.ts',
      `import type { Codemod } from '@boiled/cli';

const codemod: Codemod = ({ sourceFile, sourceFiles, args, imports }) => {
  if (sourceFile !== sourceFiles[0]) throw new Error('sourceFile debe ser sourceFiles[0]');
  imports.ensureNamedImport(sourceFile, '@boiled/shared', { name: args[0] ?? 'x', alias: undefined });
};

export default codemod;
`,
    );

    const res = await run('--script', 'codemods/with-api.ts', '--arg', 'withLogging', '--write');

    expect(res.code).toBe(0);
    expect(repo.read(HANDLER)).toContain(`import { jsonResponse, withLogging } from '@boiled/shared';`);
    const again = await run('--script', 'codemods/with-api.ts', '--arg', 'withLogging', '--write');
    expect(again.stdout).toContain('Sin cambios');
  });
});
