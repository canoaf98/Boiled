import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', 'add-test', ...argv], { cwd: repo.root });
const TEST_FILE = 'lambdas/user-create/index.test.ts';

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete'] });
});
afterEach(() => repo.cleanup());

describe('mod add-test', () => {
  it('por defecto solo simula y enseña el diff', async () => {
    const before = repo.read(TEST_FILE);
    const res = await run('--name', 'responde 400 sin cuerpo');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`~ modificar ${TEST_FILE}`);
    expect(res.stdout).toContain(`+  it.todo('responde 400 sin cuerpo');`);
    expect(res.stdout).toContain('dry-run');
    expect(repo.read(TEST_FILE)).toBe(before);
  });

  it('con --write añade un it.todo al final del describe principal', async () => {
    const before = repo.read(TEST_FILE);
    const res = await run('--name', 'responde 400 sin cuerpo', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('3 modificados');
    const after = repo.read(TEST_FILE);
    expect(after).toBe(before.replace(/\}\);\n$/, `\n  it.todo('responde 400 sin cuerpo');\n});\n`));
    expect(after.endsWith(`  });\n\n  it.todo('responde 400 sin cuerpo');\n});\n`)).toBe(true);
  });

  it('es idempotente: la segunda vez no cambia nada', async () => {
    expect((await run('--name', 'caso nuevo', '--write')).code).toBe(0);
    const after = repo.read(TEST_FILE);

    const again = await run('--name', 'caso nuevo', '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(again.stdout).toContain('3 archivos ya tenían la prueba "caso nuevo"');
    expect(repo.read(TEST_FILE)).toBe(after);
  });

  it('no duplica una prueba que ya existe, aunque use test() o comillas dobles', async () => {
    repo.write(TEST_FILE, `import { describe, test } from "vitest";\n\ndescribe("x", () => {\n  test.skip("ya está", () => {});\n});\n`);
    const res = await run('--name', 'ya está', '--filter', 'user-create', '--write');
    expect(res.stdout).toContain('Sin cambios');

    // Y respeta la costumbre del archivo: test(...) y comillas dobles.
    await run('--name', 'otra "más"', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE)).toContain(`\n\n  test.todo("otra \\"más\\"");\n});\n`);
  });

  it('con --body crea la prueba completa, async si hay await', async () => {
    const res = await run(
      '--name', 'tiene cabecera JSON',
      '--body', 'const res = await handler(createApiEvent());\nexpect(res.statusCode).toBe(200);',
      '--filter', 'user-create',
      '--write',
    );
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('1 modificado');
    expect(repo.read(TEST_FILE)).toContain(
      `\n\n  it('tiene cabecera JSON', async () => {\n` +
        `    const res = await handler(createApiEvent());\n` +
        `    expect(res.statusCode).toBe(200);\n` +
        `  });\n});\n`,
    );
    // Solo se tocó la lambda filtrada.
    expect(repo.read('lambdas/order-list/index.test.ts')).not.toContain('tiene cabecera JSON');
  });

  it('con --body-file lee el cuerpo de un archivo y le quita la sangría común', async () => {
    repo.write('cuerpo.txt', '\n      const total = 1 + 1;\n\n      if (total === 2) {\n        expect(total).toBe(2);\n      }\n');
    const res = await run('--name', 'suma', '--body-file', 'cuerpo.txt', '--filter', 'user-create', '--write');
    expect(res.code).toBe(0);
    expect(repo.read(TEST_FILE)).toContain(
      `  it('suma', () => {\n    const total = 1 + 1;\n\n    if (total === 2) {\n      expect(total).toBe(2);\n    }\n  });\n`,
    );
  });

  it('añade al import de vitest lo que falte', async () => {
    repo.write(TEST_FILE, `import { describe, it } from 'vitest';\n\ndescribe('x', () => {\n  it.todo('a');\n});\n`);
    await run('--name', 'b', '--body', 'expect(vi.fn()).not.toHaveBeenCalled();', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE)).toBe(
      `import { describe, expect, it, vi } from 'vitest';\n\ndescribe('x', () => {\n  it.todo('a');\n\n` +
        `  it('b', () => {\n    expect(vi.fn()).not.toHaveBeenCalled();\n  });\n});\n`,
    );
  });

  it('crea el describe si el archivo no tiene ninguno', async () => {
    repo.write(TEST_FILE, `import { expect, it } from 'vitest';\n\nit('suelta', () => {\n  expect(1).toBe(1);\n});\n`);
    repo.write('lambdas/user-delete/index.test.ts', '');
    await run('--name', 'nueva', '--filter', 'user-*', '--write');

    expect(repo.read(TEST_FILE)).toBe(
      `import { describe, expect, it } from 'vitest';\n\nit('suelta', () => {\n  expect(1).toBe(1);\n});\n\n` +
        `describe('user-create', () => {\n  it.todo('nueva');\n});\n`,
    );
    // Archivo vacío: también se añade el import.
    expect(repo.read('lambdas/user-delete/index.test.ts')).toBe(
      `import { describe, it } from 'vitest';\n\ndescribe('user-delete', () => {\n  it.todo('nueva');\n});\n`,
    );
  });

  it('no añade imports si el archivo usa los globales de vitest', async () => {
    repo.write(TEST_FILE, `describe('x', () => {\n  it('a', () => {});\n});\n`);
    await run('--name', 'b', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE)).toBe(`describe('x', () => {\n  it('a', () => {});\n\n  it.todo('b');\n});\n`);
  });

  it('--describe elige el describe (aunque esté anidado) o lo crea al final', async () => {
    repo.write(
      TEST_FILE,
      `import { describe, it } from 'vitest';\n\ndescribe('x', () => {\n  describe('errores', () => {\n    it.todo('a');\n  });\n});\n`,
    );
    await run('--name', 'b', '--describe', 'errores', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE)).toContain(`  describe('errores', () => {\n    it.todo('a');\n\n    it.todo('b');\n  });\n});\n`);

    await run('--name', 'c', '--describe', 'seguridad', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE).endsWith(`});\n\ndescribe('seguridad', () => {\n  it.todo('c');\n});\n`)).toBe(true);

    const again = await run('--name', 'c', '--describe', 'seguridad', '--filter', 'user-create', '--write');
    expect(again.stdout).toContain('Sin cambios');
  });

  it('respeta la sangría del archivo y un describe vacío', async () => {
    repo.write(TEST_FILE, `import { describe, it } from 'vitest';\n\ndescribe('x', () => {\n\tit.todo('a');\n});\n`);
    repo.write('lambdas/user-delete/index.test.ts', `import { describe, it } from 'vitest';\n\ndescribe('x', () => {});\n`);
    await run('--name', 'b', '--body', 'void 0;', '--filter', 'user-*', '--write');

    expect(repo.read(TEST_FILE)).toContain(`\tit.todo('a');\n\n\tit('b', () => {\n\t\tvoid 0;\n\t});\n});\n`);
    expect(repo.read('lambdas/user-delete/index.test.ts')).toContain(
      `describe('x', () => {\n  it('b', () => {\n    void 0;\n  });\n});\n`,
    );
  });

  it('con alias (describe as d, it as spec) usa los alias y no deja nombres sin importar', async () => {
    repo.write(
      TEST_FILE,
      `import { describe as d, it as spec, expect as e } from 'vitest';\n\nd('user-create', () => {\n  spec('uno', () => {\n    e(1).toBe(1);\n  });\n});\n`,
    );
    await run('--name', 'nueva', '--body', 'expect(1).toBe(1);', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE)).toBe(
      `import { describe as d, it as spec, expect as e, expect } from 'vitest';\n\nd('user-create', () => {\n  spec('uno', () => {\n    e(1).toBe(1);\n  });\n\n` +
        `  spec('nueva', () => {\n    expect(1).toBe(1);\n  });\n});\n`,
    );
    // El título ya existe (aunque se llame con alias): no se duplica.
    expect((await run('--name', 'uno', '--filter', 'user-create', '--write')).stdout).toContain('Sin cambios');
    expect((await run('--name', 'nueva', '--body', 'expect(1).toBe(1);', '--filter', 'user-create', '--write')).stdout).toContain('Sin cambios');
  });

  it('con namespace (import * as vt) escribe vt.it dentro del vt.describe e importa expect aparte', async () => {
    repo.write(
      TEST_FILE,
      `import * as vt from 'vitest';\nimport { handler } from './index.ts';\n\nvt.describe('g-ns', () => {\n  vt.it('existe', () => { vt.expect(handler).toBeDefined(); });\n});\n`,
    );
    await run('--name', 'nueva', '--body', 'expect(1).toBe(1);', '--filter', 'user-create', '--write');
    await run('--name', 'pendiente', '--describe', 'otro', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE)).toBe(
      `import * as vt from 'vitest';\nimport { handler } from './index.ts';\nimport { expect } from 'vitest';\n\n` +
        `vt.describe('g-ns', () => {\n  vt.it('existe', () => { vt.expect(handler).toBeDefined(); });\n\n` +
        `  vt.it('nueva', () => {\n    expect(1).toBe(1);\n  });\n});\n\n` +
        `vt.describe('otro', () => {\n  vt.it.todo('pendiente');\n});\n`,
    );
    expect((await run('--name', 'existe', '--filter', 'user-create', '--write')).stdout).toContain('Sin cambios');
  });

  it('no mete la prueba en un describe.skip ni en un describe.each, y usa test si es lo que se importa', async () => {
    repo.write(
      TEST_FILE,
      [
        `import type { Mock } from 'vitest';`,
        `import { describe, expect, test } from 'vitest';`,
        '',
        'const casos = [1, 2];',
        `describe.skip('saltado', () => {`,
        `  test.each(casos)('caso %i', (n) => {`,
        '    expect(n).toBeTruthy();',
        '  });',
        '});',
        '',
        `describe.each(casos)('repetido %i', (n) => {`,
        `  test('vale', () => { expect(n).toBeTruthy(); });`,
        '});',
        '',
        `describe('user-create', async () => {`,
        '  const m = null as unknown as Mock;',
        `  test('otra', () => { expect(m).toBeNull(); });`,
        '});',
        '',
      ].join('\n'),
    );
    const before = repo.read(TEST_FILE);
    await run('--name', 'nueva', '--body', 'expect(1).toBe(1);', '--filter', 'user-create', '--write');
    expect(repo.read(TEST_FILE)).toBe(
      before.replace(
        `  test('otra', () => { expect(m).toBeNull(); });\n`,
        `  test('otra', () => { expect(m).toBeNull(); });\n\n  test('nueva', () => {\n    expect(1).toBe(1);\n  });\n`,
      ),
    );
  });

  it('si solo hay describe saltados crea uno nuevo; describe.only sí vale', async () => {
    repo.write(TEST_FILE, `import { describe, it } from 'vitest';\n\ndescribe.skip('x', () => {\n  it.todo('a');\n});\n`);
    repo.write('lambdas/user-delete/index.test.ts', `import { describe, it } from 'vitest';\n\ndescribe.only('x', () => {\n  it.todo('a');\n});\n`);
    await run('--name', 'b', '--filter', 'user-*', '--write');
    expect(repo.read(TEST_FILE)).toBe(
      `import { describe, it } from 'vitest';\n\ndescribe.skip('x', () => {\n  it.todo('a');\n});\n\ndescribe('user-create', () => {\n  it.todo('b');\n});\n`,
    );
    expect(repo.read('lambdas/user-delete/index.test.ts')).toContain(`describe.only('x', () => {\n  it.todo('a');\n\n  it.todo('b');\n});\n`);
  });

  it('no sangra las líneas que continúan un template literal', async () => {
    repo.write(TEST_FILE, `import { describe, it } from 'vitest';\n\ndescribe('x', () => {\n\tit.todo('a');\n});\n`);
    const bodyFile = 'cuerpo.txt';
    repo.write(bodyFile, '  const s = `a  \n b\n`;\n  if (s) {\n    expect(s).toBe("a  \\n b\\n");\n  }\n');
    await run('--name', 'plantilla', '--body-file', bodyFile, '--filter', 'user-*', '--write');

    expect(repo.read(TEST_FILE)).toContain(
      `\tit('plantilla', () => {\n\t\tconst s = \`a  \n b\n\`;\n\t\tif (s) {\n\t\t  expect(s).toBe("a  \\n b\\n");\n\t\t}\n\t});\n`,
    );
    expect(repo.read('lambdas/user-delete/index.test.ts')).toContain(
      `  it('plantilla', () => {\n    const s = \`a  \n b\n\`;\n    if (s) {\n      expect(s).toBe("a  \\n b\\n");\n    }\n  });\n`,
    );
  });

  it('conserva CRLF', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['user-create'], eol: '\r\n' });
    expect((await run('--name', 'caso', '--body', 'expect(1).toBe(1);', '--write')).code).toBe(0);

    const text = repo.read(TEST_FILE);
    expect(text).toContain(`\r\n\r\n  it('caso', () => {\r\n    expect(1).toBe(1);\r\n  });\r\n});\r\n`);
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
  });

  it('avisa de las lambdas sin archivo de pruebas y sigue con las demás', async () => {
    rmSync(repo.path('lambdas/order-list/index.test.ts'));
    const res = await run('--name', 'caso', '--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toContain('se omite lambdas/order-list/index.test.ts');
    expect(res.stdout).toContain('2 modificados');
    expect(repo.exists('lambdas/order-list/index.test.ts')).toBe(false);
  });

  it('--json produce JSON válido con el informe', async () => {
    const res = await run('--name', 'caso', '--filter', 'user-*', '--json');
    const data = res.json<{ dryRun: boolean; added: string[]; alreadyPresent: string[]; summary: { modify: number } }>();

    expect(data.dryRun).toBe(true);
    expect(data.summary.modify).toBe(2);
    expect(data.added).toEqual(['lambdas/user-create/index.test.ts', 'lambdas/user-delete/index.test.ts']);
    expect(data.alreadyPresent).toEqual([]);
  });

  // Crea 600 archivos en disco y abre 150 con ts-morph: con la máquina cargada (toda la
  // batería en paralelo, antivirus) puede pasar de los 5 s que vitest da por defecto.
  // El plazo holgado solo evita ese falso fallo; lo que se comprueba es que las 150 cambian.
  it('aguanta 150 lambdas', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: 150 });
    const res = await run('--name', 'caso en masa', '--write', '--summary');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('150 modificados');
    expect(repo.read('lambdas/lambda-001/index.test.ts')).toContain(`it.todo('caso en masa');`);
    expect(repo.read('lambdas/lambda-150/index.test.ts')).toContain(`it.todo('caso en masa');`);

    // Y sigue siendo idempotente a esa escala.
    const again = await run('--name', 'caso en masa', '--write', '--summary');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
  }, 120_000);

  it.each([
    [['--name', '   '], 2, '--name'],
    [['--name', 'a', '--describe', ''], 2, '--describe'],
    [['--name', 'a', '--body', 'x', '--body-file', 'y'], 2, 'a la vez'],
    [['--name', 'a', '--body', 'expect(1).toBe('], 2, 'no es TypeScript válido'],
    [['--name', 'a', '--body', '}); borrar('], 2, 'no es TypeScript válido'],
    [['--name', 'a', '--body', '  '], 2, 'vacío'],
    [['--name', 'a', '--body-file', 'no-existe.txt'], 1, 'No existe'],
    [['--name', 'a', '--filter', 'nada-*'], 1, 'No hay ningún archivo de pruebas'],
    [[], 2, '--name'],
  ])('rechaza %j', async (argv, code, message) => {
    const before = repo.read(TEST_FILE);
    const res = await run(...argv, '--write');
    expect(res.code).toBe(code);
    expect(res.stderr).toContain(message);
    expect(repo.read(TEST_FILE)).toBe(before);
  });
});
