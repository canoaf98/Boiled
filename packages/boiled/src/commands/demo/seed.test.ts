import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  discoverComponents,
  discoverLambdas,
  discoverWebs,
  isKebabCase,
  resolveTargets,
  toPosix,
  workspaceAt,
} from '../../core/index.ts';
import { createTsProject } from '../../core/project.ts';
import { createTempMonorepo, runCommand } from '../../testing/index.ts';
import { demoHandlerStyle, demoLambdaName, demoWebName, HANDLER_STYLES, MAX_LAMBDAS, MAX_WEBS } from './seed.ts';

// Todo se genera dentro de una carpeta temporal propia que se borra al terminar.
let sandbox: string;
let demo: string;
const extraDirs: string[] = [];

beforeEach(() => {
  sandbox = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'boiled-seed-test-')));
  demo = path.join(sandbox, 'demo');
});

afterEach(() => {
  for (const dir of [sandbox, ...extraDirs.splice(0)]) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

const read = (relPath: string): string => readFileSync(path.join(demo, relPath), 'utf8');
const seed = (...args: string[]) => runCommand(['demo', 'seed', ...args], { cwd: sandbox });

interface SeedJson {
  root: string;
  mode: 'new' | 'existing';
  lambdas: number;
  webs: number;
  dryRun: boolean;
  applied: boolean;
  summary: { create: number; modify: number; skip: number; conflict: number };
  changes: { kind: string; path: string }[];
}

describe('demo seed: nombres', () => {
  it('genera nombres únicos y en kebab-case aunque se pidan más de 200', () => {
    const names = Array.from({ length: 450 }, (_, index) => demoLambdaName(index));

    expect(new Set(names).size).toBe(names.length);
    expect(names.every(isKebabCase)).toBe(true);
    expect(names.slice(0, 3)).toEqual(['user-create', 'user-get', 'user-list']);
    expect(names[200]).toBe('user-create-v2');
  });

  it('las webs también tienen nombres únicos y válidos', () => {
    const names = Array.from({ length: MAX_WEBS }, (_, index) => demoWebName(index));

    expect(new Set(names).size).toBe(names.length);
    expect(names.every(isKebabCase)).toBe(true);
    expect(names[0]).toBe('admin');
  });

  it('alterna todos los estilos de handler', () => {
    const styles = new Set(Array.from({ length: HANDLER_STYLES.length }, (_, index) => demoHandlerStyle(index)));

    expect(styles.size).toBe(HANDLER_STYLES.length);
  });
});

describe('demo seed: monorepo nuevo', () => {
  it('por defecto solo simula: imprime el destino y no crea nada', async () => {
    const res = await seed('--count', '3', '--dir', 'demo');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`Destino: ${toPosix(demo)}`);
    expect(res.stdout).toContain('+ crear     lerna.json');
    expect(res.stdout).toContain('+ crear     lambdas/user-create/index.ts');
    expect(res.stdout).toContain('+++ b/lambdas/user-create/index.ts');
    expect(res.stdout).toContain('No se escribió nada');
    expect(existsSync(demo)).toBe(false);
  });

  it('con --write crea un monorepo que el propio core sabe leer', async () => {
    const res = await seed('--count', '14', '--webs', '2', '--dir', 'demo', '--write', '--summary');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho:');
    expect(res.stdout).toContain(`--root "${toPosix(demo)}"`);

    const ws = workspaceAt(demo);
    const lambdas = discoverLambdas(ws);
    expect(lambdas).toHaveLength(14);
    expect(lambdas.every((lambda) => lambda.hasTest)).toBe(true);
    expect(lambdas.find((lambda) => lambda.name === 'user-create')?.packageName).toBe('@boiled/lambda-user-create');
    expect(discoverWebs(ws).map((web) => web.name)).toEqual(['admin', 'store']);
    expect(discoverComponents(ws)).toHaveLength(8);

    for (const file of ['lerna.json', 'package.json', 'boiled.config.json', 'tsconfig.base.json', 'vitest.config.ts', 'README.md']) {
      expect(existsSync(path.join(demo, file)), file).toBe(true);
    }
    expect(read('packages/shared/src/index.ts')).toContain('export function withLogging');
    // Regresión: `new lambda` importa HttpError y withErrorHandling; el shared del demo debe ofrecerlos.
    for (const name of ['jsonResponse', 'errorResponse', 'parseJsonBody', 'withLogging', 'withErrorHandling', 'createApiEvent']) {
      expect(read('packages/shared/src/index.ts'), name).toContain(`export function ${name}`);
    }
    expect(read('packages/shared/src/index.ts')).toContain('export class HttpError');
    // Regresión: jsonResponse acepta cabeceras extra, igual que el de @boiled/shared (lo usa docs/CODEMODS.md).
    expect(read('packages/shared/src/index.ts')).toContain('headers: Record<string, string> = {},');
    // El barril de cada web reexporta sus componentes.
    expect(read('webs/admin/src/components/index.ts').match(/^export \* from/gm)).toHaveLength(4);
    expect(JSON.parse(read('package.json'))).toMatchObject({ private: true, workspaces: ['packages/*', 'lambdas/*', 'webs/*'] });
    // Los archivos nuevos van con LF.
    expect(read('lambdas/user-create/index.ts')).not.toContain('\r\n');
  });

  it('las lambdas usan estilos e imports distintos', async () => {
    await seed('--count', '6', '--webs', '0', '--dir', 'demo', '--write', '--summary');

    expect(read('lambdas/user-create/index.ts')).toContain('export const handler = async (event: APIGatewayProxyEvent)');
    expect(read('lambdas/user-get/index.ts')).toContain('export async function handler(');
    expect(read('lambdas/user-list/index.ts')).toContain('export const handler: Handler = async (event) =>');
    expect(read('lambdas/user-update/index.ts')).toContain("import { errorResponse, jsonResponse, parseJsonBody } from '@boiled/shared';");
    expect(read('lambdas/user-update/index.ts')).toContain('function buildMessage(');
    expect(read('lambdas/user-delete/index.ts')).toContain("import { randomUUID } from 'node:crypto';");
    expect(read('lambdas/user-delete/index.ts')).toContain('console.log(');
    expect(read('lambdas/user-search/index.ts')).toContain('export const handler = withLogging(');
    expect(discoverWebs(workspaceAt(demo))).toEqual([]);
  });

  it('todo el TypeScript generado es sintácticamente válido', async () => {
    await seed('--count', '12', '--webs', '6', '--dir', 'demo', '--write', '--summary');

    const ws = workspaceAt(demo);
    const files = [...resolveTargets(ws, 'sources'), 'vitest.config.ts', 'vitest.setup.ts'];
    const project = createTsProject();
    const problems: string[] = [];
    // Primero se cargan todos y después se pide el programa UNA vez: pedirlo
    // tras cada archivo lo reconstruye entero y la prueba tarda segundos.
    const sources = files.map((file) => project.createSourceFile(ws.abs(file), read(file), { overwrite: true }));
    const program = project.getProgram();
    for (const [index, source] of sources.entries()) {
      const file = files[index] ?? '';
      for (const diagnostic of program.getSyntacticDiagnostics(source)) {
        problems.push(`${file}: ${String(diagnostic.getMessageText())}`);
      }
    }

    // 12 lambdas × 2 + shared + 6 webs × (5 propios, con el barril + 4 componentes × 3) + 2 de la raíz.
    expect(files).toHaveLength(12 * 2 + 1 + 6 * 17 + 2);
    expect(problems).toEqual([]);
  });

  it('los handlers generados se pueden ejecutar', async () => {
    await seed('--count', '6', '--webs', '0', '--dir', 'demo', '--write', '--summary');
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    type Handler = (event: Record<string, unknown>) => Promise<{ statusCode: number; body: string }>;

    try {
      for (let index = 0; index < 6; index += 1) {
        const name = demoLambdaName(index);
        const url = pathToFileURL(path.join(demo, 'lambdas', name, 'index.ts')).href;
        const module = (await import(/* @vite-ignore */ url)) as { handler: Handler };
        const res = await module.handler({
          body: JSON.stringify({ name: 'Ana' }),
          httpMethod: 'POST',
          path: `/${name}`,
          resource: `/${name}`,
          pathParameters: null,
          queryStringParameters: null,
        });

        expect(res.statusCode, name).toBeLessThan(300);
        expect(JSON.parse(res.body), name).toMatchObject({ lambda: name });
      }
      expect(log).toHaveBeenCalled();
      expect(info).toHaveBeenCalled();
    } finally {
      info.mockRestore();
      log.mockRestore();
    }
  });

  it('es idempotente: la segunda vez no cambia nada', async () => {
    await seed('--count', '8', '--dir', 'demo', '--write', '--summary');
    const before = read('lambdas/user-get/index.ts');

    const res = await seed('--count', '8', '--dir', 'demo', '--write', '--summary');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Sin cambios');
    expect(read('lambdas/user-get/index.ts')).toBe(before);
  });

  it('al repetir con más lambdas solo añade las que faltan', async () => {
    await seed('--count', '3', '--dir', 'demo', '--write', '--summary');

    const res = await seed('--count', '5', '--dir', 'demo', '--write', '--json');
    const data = res.json<SeedJson>();

    expect(data.mode).toBe('existing');
    expect(data.summary.create).toBe(2 * 4);
    expect(discoverLambdas(workspaceAt(demo))).toHaveLength(5);
  });

  it('no pisa una lambda editada a mano salvo con --force', async () => {
    await seed('--count', '3', '--dir', 'demo', '--write', '--summary');
    const original = read('lambdas/user-get/index.ts');
    const edited = `${original}// Cambio hecho a mano.\n`;
    writeFileSync(path.join(demo, 'lambdas/user-get/index.ts'), edited, 'utf8');

    const kept = await seed('--count', '3', '--dir', 'demo', '--write');
    expect(kept.code).toBe(0);
    expect(kept.stdout).toContain('= omitir    lambdas/user-get/index.ts');
    expect(read('lambdas/user-get/index.ts')).toBe(edited);

    const forced = await seed('--count', '3', '--dir', 'demo', '--write', '--force');
    expect(forced.code).toBe(0);
    expect(read('lambdas/user-get/index.ts')).toBe(original);
  });

  it('--json en dry-run da JSON válido con la ruta y no escribe', async () => {
    const res = await seed('--count', '2', '--webs', '1', '--dir', 'demo', '--json');
    const data = res.json<SeedJson>();

    expect(res.code).toBe(0);
    expect(data).toMatchObject({ root: toPosix(demo), mode: 'new', lambdas: 2, webs: 1, dryRun: true, applied: false });
    expect(data.changes.map((change) => change.path)).toContain('lambdas/user-get/index.test.ts');
    expect(data.changes.every((change) => change.kind === 'create')).toBe(true);
    expect(existsSync(demo)).toBe(false);
  });

  it('sin --dir usa una carpeta nueva del directorio temporal', async () => {
    const tmp = toPosix(realpathSync.native(os.tmpdir()));

    const dry = await seed('--count', '1', '--webs', '0', '--json');
    const dryRoot = dry.json<SeedJson>().root;
    expect(dryRoot.startsWith(`${tmp}/boiled-demo-`)).toBe(true);
    expect(existsSync(dryRoot)).toBe(false);

    const res = await seed('--count', '1', '--webs', '0', '--write', '--json');
    const data = res.json<SeedJson>();
    extraDirs.push(data.root);

    expect(res.code).toBe(0);
    expect(data.applied).toBe(true);
    expect(data.root).not.toBe(dryRoot);
    expect(data.root.startsWith(`${tmp}/boiled-demo-`)).toBe(true);
    expect(existsSync(path.join(data.root, 'lambdas/user-create/index.ts'))).toBe(true);
    // No se ha colado nada en la carpeta desde la que se lanzó el comando.
    expect(existsSync(path.join(sandbox, 'lambdas'))).toBe(false);
  });

  it('--count 0 crea solo el esqueleto y las webs', async () => {
    const res = await seed('--count', '0', '--webs', '1', '--dir', 'demo', '--write', '--summary');

    expect(res.code).toBe(0);
    expect(discoverLambdas(workspaceAt(demo))).toEqual([]);
    expect(discoverWebs(workspaceAt(demo))).toHaveLength(1);
  });
});

describe('demo seed: monorepo existente', () => {
  it('añade lambdas sin tocar la raíz ni las que ya existen', async () => {
    const repo = createTempMonorepo({ lambdas: ['user-create'], eol: '\r\n' });
    extraDirs.push(repo.root);
    const rootPackage = repo.read('package.json');
    const existing = repo.read('lambdas/user-create/index.ts');

    const res = await seed('--count', '3', '--dir', repo.root, '--write');

    expect(res.code).toBe(0);
    expect(res.stdout).toContain('monorepo existente');
    expect(res.stdout).toContain('= omitir    lambdas/user-create/index.ts');
    expect(repo.read('package.json')).toBe(rootPackage);
    // La lambda que ya estaba conserva su contenido y su CRLF.
    expect(repo.read('lambdas/user-create/index.ts')).toBe(existing);
    expect(existing).toContain('\r\n');
    expect(repo.exists('lambdas/user-get/index.ts')).toBe(true);
    expect(repo.exists('lambdas/user-list/index.test.ts')).toBe(true);
    // Por defecto no se añaden webs a un monorepo que ya existe.
    expect(repo.exists('webs/admin/package.json')).toBe(false);
  });

  it('respeta la configuración del monorepo (directorios, scope y nombre del handler)', async () => {
    const repo = createTempMonorepo({
      lambdas: [],
      config: { lambdasDir: 'functions', scope: '@acme', handlerExport: 'main', websDir: 'apps' },
    });
    extraDirs.push(repo.root);

    // También vale --root en lugar de --dir.
    const res = await seed('--count', '2', '--webs', '1', '--root', repo.root, '--write', '--summary');

    expect(res.code).toBe(0);
    expect(repo.read('functions/user-get/index.ts')).toContain('export async function main(');
    expect(repo.read('functions/user-get/index.ts')).toContain("from '@acme/shared'");
    expect(repo.read('functions/user-get/index.test.ts')).toContain("import { main } from './index.ts';");
    expect(repo.exists('apps/admin/src/components/Button/Button.tsx')).toBe(true);
    expect(repo.exists('lambdas')).toBe(false);
  });
});

describe('demo seed: entradas inválidas', () => {
  it.each([
    ['--count', 'muchas'],
    ['--count=-1'],
    ['--count', String(MAX_LAMBDAS + 1)],
    ['--webs', String(MAX_WEBS + 1)],
    ['--webs', '1.5'],
    ['sobra'],
  ])('rechaza %s %s con código 2', async (...args) => {
    const res = await seed(...args.filter((arg): arg is string => arg !== undefined), '--dir', 'demo', '--write');

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('Error:');
    expect(existsSync(demo)).toBe(false);
  });

  it('rechaza un --dir vacío', async () => {
    const res = await seed('--count', '1', '--dir', '', '--write');

    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--dir no puede estar vacío');
    expect(existsSync(path.join(sandbox, 'lerna.json'))).toBe(false);
  });

  it('no escribe en un directorio con contenido que no es un monorepo', async () => {
    mkdirSync(demo);
    writeFileSync(path.join(demo, 'notas.txt'), 'importante\n', 'utf8');

    const res = await seed('--count', '2', '--dir', 'demo', '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('no está vacío');
    expect(existsSync(path.join(demo, 'lerna.json'))).toBe(false);
  });

  it('acepta un directorio vacío que ya existe', async () => {
    mkdirSync(demo);

    const res = await seed('--count', '1', '--dir', 'demo', '--write', '--summary');

    expect(res.code).toBe(0);
    expect(existsSync(path.join(demo, 'lerna.json'))).toBe(true);
  });

  it('falla si el destino es un archivo', async () => {
    writeFileSync(path.join(sandbox, 'demo'), 'soy un archivo\n', 'utf8');

    const res = await seed('--count', '1', '--dir', 'demo', '--write');

    expect(res.code).toBe(1);
    expect(res.stderr).toContain('es un archivo');
  });

  it('avisa de que --filter no se usa', async () => {
    const res = await seed('--count', '1', '--dir', 'demo', '--filter', 'user-*', '--summary');

    expect(res.code).toBe(0);
    expect(res.stderr).toContain('no usa --filter');
    expect(res.stderr.match(/no usa --filter/g)).toHaveLength(1);
  });
});
