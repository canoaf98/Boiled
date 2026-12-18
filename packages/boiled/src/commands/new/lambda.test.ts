import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['new', 'lambda', ...argv], { cwd: repo.root });

beforeEach(() => {
  repo = createTempMonorepo({ lambdas: ['user-create'] });
});
afterEach(() => repo.cleanup());

const FILES = ['index.ts', 'index.test.ts', 'package.json', 'tsconfig.json'];

interface PlanData {
  dryRun: boolean;
  applied: boolean;
  summary: { create: number; conflict: number };
  changes: { kind: string; path: string }[];
}

describe('new lambda', () => {
  it('por defecto solo simula y muestra lo que crearía', async () => {
    const res = await run('pagos');

    expect(res.code).toBe(0);
    for (const file of FILES) expect(res.stdout).toContain(`+ crear     lambdas/pagos/${file}`);
    expect(res.stdout).toContain('+export const handler = withErrorHandling(');
    expect(res.stdout).toContain('dry-run');
    expect(repo.exists('lambdas/pagos/index.ts')).toBe(false);
  });

  it('con --write crea los cuatro archivos', async () => {
    const res = await run('pagos', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 4 creados.');
    for (const file of FILES) expect(repo.exists(`lambdas/pagos/${file}`)).toBe(true);

    const handler = repo.read('lambdas/pagos/index.ts');
    expect(handler).toContain(`import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';`);
    expect(handler).toContain(`from '@boiled/shared';`);
    expect(handler).toContain(`const METHOD = 'GET';`);
    expect(handler).toContain('// TODO: escribe aquí la lógica de la lambda');

    const test = repo.read('lambdas/pagos/index.test.ts');
    expect(test).toContain(`import { handler } from './index.ts';`);
    expect(test).toContain('responde 200');
    expect(test).toContain('responde 405');

    const pkg = JSON.parse(repo.read('lambdas/pagos/package.json')) as Record<string, unknown>;
    expect(pkg['name']).toBe('@boiled/lambda-pagos');
    expect(pkg['dependencies']).toEqual({ '@boiled/shared': '*' });
    // La versión sale del package.json raíz: yarn.lock no cambia.
    expect(pkg['devDependencies']).toEqual({ '@types/aws-lambda': '^8.10.0' });

    const tsconfig = JSON.parse(repo.read('lambdas/pagos/tsconfig.json')) as Record<string, unknown>;
    expect(tsconfig['extends']).toBe('../../tsconfig.base.json');
  });

  it('es idempotente: repetirlo no cambia nada', async () => {
    await run('pagos', '--write');
    const before = repo.read('lambdas/pagos/index.ts');

    const again = await run('pagos', '--write');

    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(repo.read('lambdas/pagos/index.ts')).toBe(before);
  });

  it('no sobrescribe una lambda existente salvo con --force', async () => {
    repo.write('lambdas/user-create/index.ts', '// mi código\n');

    const blocked = await run('user-create', '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toContain('! conflicto lambdas/user-create/index.ts');
    expect(blocked.stderr).toContain('--force');
    expect(repo.read('lambdas/user-create/index.ts')).toBe('// mi código\n');

    const forced = await run('user-create', '--write', '--force');
    expect(forced.code).toBe(0);
    expect(repo.read('lambdas/user-create/index.ts')).toContain('withErrorHandling');
  });

  it('si una de varias choca, no escribe ninguna', async () => {
    repo.write('lambdas/user-create/index.ts', '// mi código\n');

    const res = await run('nueva', 'user-create', '--write');

    expect(res.code).toBe(1);
    expect(repo.exists('lambdas/nueva/index.ts')).toBe(false);
  });

  it('--method POST genera un handler que lee el cuerpo y responde 201', async () => {
    await run('order-create', '--method', 'POST', '--write');

    const handler = repo.read('lambdas/order-create/index.ts');
    expect(handler).toContain(`const METHOD = 'POST';`);
    expect(handler).toContain('parseJsonBody<Input>(event)');
    expect(handler).toContain('return jsonResponse(201, result);');
    expect(repo.read('lambdas/order-create/index.test.ts')).toContain('responde 400');
  });

  it('--method acepta minúsculas y distingue los métodos sin cuerpo', async () => {
    await run('order-delete', '--method', 'delete', '--write');

    const handler = repo.read('lambdas/order-delete/index.ts');
    expect(handler).toContain(`const METHOD = 'DELETE';`);
    expect(handler).not.toContain('parseJsonBody');
    expect(repo.read('lambdas/order-delete/index.test.ts')).toContain(`httpMethod: 'DELETE'`);
  });

  it('rechaza un --method desconocido', async () => {
    const res = await run('pagos', '--method', 'TRACE', '--write');

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Valores posibles: GET, POST, PUT, PATCH, DELETE.');
    expect(repo.exists('lambdas/pagos/index.ts')).toBe(false);
  });

  it('crea varias de golpe', async () => {
    const res = await run('uno', 'dos', 'tres', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 12 creados.');
    for (const name of ['uno', 'dos', 'tres']) {
      expect(repo.read(`lambdas/${name}/index.ts`)).toContain(`lambda: '${name}'`);
    }
  });

  it('un nombre repetido se crea una sola vez', async () => {
    const res = await run('uno', 'uno', '--json');

    expect(res.json<PlanData>().summary.create).toBe(4);
  });

  it('--from-file lee un nombre por línea (ignora vacías, comentarios y CRLF)', async () => {
    repo.write('lista.txt', '# lambdas de pedidos\r\norder-list\r\n\r\n  order-get  \r\nuno\r\n');

    const res = await run('uno', '--from-file', 'lista.txt', '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 12 creados.');
    for (const name of ['uno', 'order-list', 'order-get']) {
      expect(repo.exists(`lambdas/${name}/index.ts`)).toBe(true);
    }
  });

  it('--from-file avisa de la línea con un nombre no válido y no crea nada', async () => {
    repo.write('lista.txt', 'order-list\nOrderGet\n');

    const res = await run('--from-file', 'lista.txt', '--write');

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('lista.txt:2:');
    expect(res.stderr).toContain('order-get');
    expect(repo.exists('lambdas/order-list/index.ts')).toBe(false);
  });

  it('--from-file falla si el archivo no existe o está vacío', async () => {
    const missing = await run('--from-file', 'no-existe.txt');
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('no-existe.txt');

    repo.write('vacia.txt', '# nada\n\n');
    const empty = await run('--from-file', 'vacia.txt');
    expect(empty.code).toBe(2);
    expect(empty.stderr).toContain('no contiene ningún nombre');
  });

  it('sin nombres es un error de uso', async () => {
    const res = await run('--write');

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Falta el argumento <nombre>');
  });

  it.each(['Pagos', 'user_create', '../pagos', 'a/b', '-x-', '9lives'])('rechaza el nombre %j', async (name) => {
    const res = await run('valida', '--write', '--', name);

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
    expect(repo.exists('lambdas/valida/index.ts')).toBe(false);
  });

  it('--dir cambia el directorio y avisa si no es un workspace', async () => {
    const res = await run('pagos', '--dir', 'servicios/api', '--write');

    expect(res.code).toBe(0);
    expect(res.stderr).toContain('"servicios/api/*" no está en los workspaces');
    expect(repo.exists('servicios/api/pagos/index.ts')).toBe(true);
    expect(repo.exists('lambdas/pagos/index.ts')).toBe(false);

    const tsconfig = JSON.parse(repo.read('servicios/api/pagos/tsconfig.json')) as Record<string, unknown>;
    expect(tsconfig['extends']).toBe('../../../tsconfig.base.json');
  });

  it('con el directorio de la configuración no avisa', async () => {
    const res = await run('pagos', '--dir', 'lambdas');

    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
  });

  it.each(['../fuera', 'lambdas/../../fuera', '/abs', '.'])('rechaza --dir %j', async (dir) => {
    const res = await run('pagos', `--dir=${dir}`, '--write');

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--dir');
  });

  it('respeta la configuración: scope, directorio, archivos y nombre del export', async () => {
    repo.cleanup();
    repo = createTempMonorepo({
      lambdas: [],
      config: { scope: '@acme', lambdasDir: 'functions', handlerFile: 'main.ts', testFile: 'main.test.ts', handlerExport: 'run' },
    });

    expect((await run('pagos', '--write')).code).toBe(0);

    expect(repo.read('functions/pagos/main.ts')).toContain('export const run = withErrorHandling(');
    expect(repo.read('functions/pagos/main.ts')).toContain(`from '@acme/shared';`);
    expect(repo.read('functions/pagos/main.test.ts')).toContain(`import { run } from './main.ts';`);
    expect(repo.read('functions/pagos/package.json')).toContain('"@acme/lambda-pagos"');
  });

  it('--json describe el plan', async () => {
    const data = (await run('pagos', 'cobros', '--json')).json<PlanData>();

    expect(data.dryRun).toBe(true);
    expect(data.applied).toBe(false);
    expect(data.summary.create).toBe(8);
    expect(data.changes[0]).toMatchObject({ kind: 'create', path: 'lambdas/pagos/index.ts' });
  });

  it('funciona desde un subdirectorio del monorepo', async () => {
    const inside = await runCommand(['new', 'lambda', 'pagos', '--write'], { cwd: repo.path('lambdas', 'user-create') });
    expect(inside.code).toBe(0);
    expect(repo.exists('lambdas/pagos/index.ts')).toBe(true);
  });

  it('aguanta cientos de nombres en una sola ejecución', async () => {
    const names = Array.from({ length: 200 }, (_, index) => `masiva-${index + 1}`);
    repo.write('lista.txt', names.join('\n'));

    const res = await run('--from-file', 'lista.txt', '--write', '--summary');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 800 creados.');
    expect(repo.exists('lambdas/masiva-200/index.test.ts')).toBe(true);
  });

  it('la ayuda muestra un solo argumento y las opciones propias', async () => {
    const res = await run('--help');

    expect(res.code).toBe(0);
    expect(res.stdout.match(/\[nombre\.\.\.\]/g)).toHaveLength(1);
    expect(res.stdout).toContain('--from-file <archivo>');
  });
});

describe('el handler generado funciona', () => {
  interface Result {
    statusCode: number;
    body: string;
  }
  type Handler = (event: Record<string, unknown>) => Promise<Result>;

  // El handler solo importa @boiled/shared, que vitest resuelve al código fuente del repo.
  async function load(name: string): Promise<Handler> {
    const url = pathToFileURL(repo.path('lambdas', name, 'index.ts')).href;
    const module = (await import(/* @vite-ignore */ url)) as { handler: Handler };
    return module.handler;
  }

  it('GET: 200 en el caso feliz y 405 con otro método', async () => {
    await run('consulta', '--write');
    const handler = await load('consulta');

    const ok = await handler({ httpMethod: 'GET', queryStringParameters: { id: '1' }, body: null });
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ lambda: 'consulta', query: { id: '1' } });

    expect((await handler({ httpMethod: 'POST', queryStringParameters: null, body: null })).statusCode).toBe(405);
  });

  it('POST: 201 con cuerpo, 400 sin cuerpo o con JSON roto', async () => {
    await run('alta', '--method', 'POST', '--write');
    const handler = await load('alta');

    const ok = await handler({ httpMethod: 'POST', body: '{"id":1}' });
    expect(ok.statusCode).toBe(201);
    expect(JSON.parse(ok.body)).toEqual({ lambda: 'alta', input: { id: 1 } });

    expect((await handler({ httpMethod: 'POST', body: null })).statusCode).toBe(400);
    expect((await handler({ httpMethod: 'POST', body: '{no' })).statusCode).toBe(400);
    expect((await handler({ httpMethod: 'GET', body: null })).statusCode).toBe(405);
  });
});

describe('new lambda: nombres reservados', () => {
  it.each(['dist', 'build', 'coverage'])('rechaza %j: Boiled y vitest ignoran esa carpeta', async (name) => {
    const res = await run(name, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('reservado');
    expect(res.stderr).toContain(`Pista: Elige otro nombre, p. ej. "${name}-api".`);
    expect(repo.exists(`lambdas/${name}/index.ts`)).toBe(false);
  });

  it.each(['con', 'nul', 'aux', 'prn', 'com1', 'lpt1'])('rechaza el dispositivo de Windows %j', async (name) => {
    const res = await run('pagos', name, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('reservado por Windows');
    // Se valida antes de tocar nada: tampoco se crea la lambda válida.
    expect(repo.exists('lambdas/pagos/index.ts')).toBe(false);
  });

  it('la pista de un nombre que empieza por dígito no propone otro nombre inválido', async () => {
    const res = await run('2fa');
    expect(res.code).toBe(2);
    expect(res.stderr).not.toContain('2-fa');
    expect(res.stderr).toContain('Pista: El nombre debe empezar por una letra.');
  });
});

describe('new lambda con un --root que no es un monorepo', () => {
  it('no crea nada en un directorio cualquiera', async () => {
    repo.write('vacio/.keep', '');
    const res = await run('foo', '--root', 'vacio', '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('no es la raíz de un monorepo');
    // La pista enseña la raíz de verdad, la que tiene lerna.json.
    expect(res.stderr).toContain(`--root "${repo.root.replaceAll('\\', '/')}"`);
    expect(repo.exists('vacio/lambdas')).toBe(false);
  });
});

describe('new lambda con --filter', () => {
  it('avisa de que no lo usa en vez de ignorarlo en silencio', async () => {
    const res = await run('zeta-get', '--filter', 'nada-*', '--summary');
    expect(res.code).toBe(0);
    expect(res.stderr).toContain('Aviso: "new lambda" no usa --filter');
    expect(res.stdout).toContain('4 creados');
  });
});
