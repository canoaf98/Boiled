// Pruebas de escala: ¿aguanta core un monorepo con 200 lambdas?
//
// El monorepo se genera una sola vez con `boiled demo seed` en el directorio
// temporal del sistema (200 lambdas con seis estilos de handler + 2 webs) y
// se borra al terminar. Cada operación se cronometra: al final se imprime una
// tabla con los tiempos reales y cada una debe quedar por debajo de un umbral
// holgado (pensado para detectar regresiones graves, no para afinar).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ChangePlan,
  discoverComponents,
  discoverLambdas,
  discoverUnits,
  discoverWebs,
  findUnit,
  formatTable,
  globFiles,
  resolveTargets,
  type Workspace,
  workspaceAt,
} from './core/index.ts';
import { openTsProject } from './core/project.ts';
import { initGitRepo, runCommand } from './testing/index.ts';

const LAMBDAS = 200;
const WEBS = 2;
/** Archivos .ts/.tsx por web: main, App, App.test, vite.config, el barril + 4 componentes × 3 (vite-env.d.ts no cuenta). */
const SOURCES_PER_WEB = 17;
/** Seis estilos de handler que se alternan: 200 / 6 → 33 lambdas de cada uno de los cuatro últimos ("body", "helper", "wrapped"…). */
const STYLE_COUNT = 33;

/** Umbrales en milisegundos. Los tiempos reales son entre 10 y 100 veces menores. */
const LIMIT = {
  seed: 60_000,
  discovery: 5_000,
  targets: 5_000,
  project: 20_000,
  plan: 20_000,
  /** Un comando completo sobre 200 lambdas (en la práctica, 1-3 s). */
  command: 30_000,
};

const timings: [label: string, ms: number, limit: number][] = [];

/** Ejecuta `fn`, apunta cuánto tardó y comprueba el umbral. */
function measure<T>(label: string, limit: number, fn: () => T): T {
  const start = performance.now();
  const result = fn();
  const ms = performance.now() - start;
  timings.push([label, ms, limit]);
  expect(ms, `${label} tardó ${ms.toFixed(0)} ms (límite ${limit} ms)`).toBeLessThan(limit);
  return result;
}

let root: string;
let ws: Workspace;

beforeAll(async () => {
  const sandbox = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'boiled-scale-')));
  root = path.join(sandbox, 'demo');

  const start = performance.now();
  const res = await runCommand(
    ['demo', 'seed', '--count', String(LAMBDAS), '--webs', String(WEBS), '--dir', root, '--write', '--json'],
    { cwd: sandbox },
  );
  timings.push([`demo seed --count ${LAMBDAS} --write`, performance.now() - start, LIMIT.seed]);
  if (res.code !== 0) throw new Error(`demo seed falló (${res.code}): ${res.stderr}`);

  ws = workspaceAt(root);
}, LIMIT.seed);

afterAll(() => {
  if (root !== undefined) {
    rmSync(path.dirname(root), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
  const rows = timings.map(([label, ms, limit]) => [label, `${ms.toFixed(1)} ms`, `(límite ${limit} ms)`]);
  // Único console.log del paquete: es el informe de tiempos de esta prueba.
  console.log(`\nTiempos con ${LAMBDAS} lambdas y ${WEBS} webs:\n${formatTable(rows)}\n`);
});

describe(`escala: ${LAMBDAS} lambdas`, () => {
  it('la generación termina dentro del umbral', () => {
    const [, ms] = timings[0] ?? ['', Number.POSITIVE_INFINITY];

    expect(ms).toBeLessThan(LIMIT.seed);
  });

  describe('descubrimiento', () => {
    it('encuentra todas las lambdas, con su prueba y su nombre de paquete', () => {
      const lambdas = measure('discoverLambdas', LIMIT.discovery, () => discoverLambdas(ws));

      expect(lambdas).toHaveLength(LAMBDAS);
      expect(lambdas.every((lambda) => lambda.hasTest)).toBe(true);
      expect(lambdas.every((lambda) => lambda.packageName === `@boiled/lambda-${lambda.name}`)).toBe(true);
      // Ordenadas por nombre y con rutas con "/".
      const names = lambdas.map((lambda) => lambda.name);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en')));
      expect(lambdas[0]?.handlerPath).toBe('lambdas/account-archive/index.ts');
    });

    it('acota con --filter sin recorrer de más', () => {
      const users = measure('discoverLambdas --filter "user-*"', LIMIT.discovery, () =>
        discoverLambdas(ws, { filter: ['user-*'] }),
      );
      const notUsers = discoverLambdas(ws, { filter: ['!user-*'] });

      expect(users).toHaveLength(10);
      expect(notUsers).toHaveLength(LAMBDAS - 10);
    });

    it('lista webs, componentes y todas las unidades', () => {
      const webs = measure('discoverWebs', LIMIT.discovery, () => discoverWebs(ws));
      const components = measure('discoverComponents', LIMIT.discovery, () => discoverComponents(ws));
      const units = measure('discoverUnits', LIMIT.discovery, () => discoverUnits(ws));

      expect(webs).toHaveLength(WEBS);
      expect(components).toHaveLength(WEBS * 4);
      // Lambdas + webs + el paquete shared.
      expect(units).toHaveLength(LAMBDAS + WEBS + 1);
    });

    it('localiza una unidad concreta entre todas', () => {
      const unit = measure('findUnit', LIMIT.discovery, () => findUnit(ws, 'refund-validate', ['lambda']));

      expect(unit.relDir).toBe('lambdas/refund-validate');
      expect(() => findUnit(ws, 'no-existe')).toThrow(/No se encontró/);
    });
  });

  describe('resolución de objetivos', () => {
    it('resuelve cada conjunto de --target', () => {
      const handlers = measure('resolveTargets handlers', LIMIT.targets, () => resolveTargets(ws, 'handlers'));
      const tests = measure('resolveTargets tests', LIMIT.targets, () => resolveTargets(ws, 'tests'));
      const lambdas = measure('resolveTargets lambdas', LIMIT.targets, () => resolveTargets(ws, 'lambdas'));
      const webs = measure('resolveTargets webs', LIMIT.targets, () => resolveTargets(ws, 'webs'));
      const sources = measure('resolveTargets sources', LIMIT.targets, () => resolveTargets(ws, 'sources'));
      const packages = measure('resolveTargets package-json', LIMIT.targets, () => resolveTargets(ws, 'package-json'));

      expect(handlers).toHaveLength(LAMBDAS);
      expect(tests).toHaveLength(LAMBDAS);
      expect(lambdas).toHaveLength(LAMBDAS * 2);
      expect(webs).toHaveLength(WEBS * SOURCES_PER_WEB);
      expect(sources).toHaveLength(LAMBDAS * 2 + WEBS * SOURCES_PER_WEB + 1);
      expect(packages).toHaveLength(LAMBDAS + WEBS + 1);
      // Sin repetidos y siempre con "/".
      expect(new Set(sources).size).toBe(sources.length);
      expect(sources.some((file) => file.includes('\\'))).toBe(false);
    });

    it('aplica --filter y las exclusiones', () => {
      const orders = measure('resolveTargets handlers --filter "lambdas/order-*"', LIMIT.targets, () =>
        resolveTargets(ws, 'handlers', { filter: ['lambdas/order-*'] }),
      );
      const noTests = resolveTargets(ws, 'lambdas', { filter: ['!*.test.ts'] });
      const ignored = resolveTargets(ws, 'handlers', { ignore: ['lambdas/user-*/**'] });

      expect(orders).toHaveLength(10);
      expect(orders.every((file) => file.startsWith('lambdas/order-') && file.endsWith('/index.ts'))).toBe(true);
      expect(noTests).toHaveLength(LAMBDAS);
      expect(ignored).toHaveLength(LAMBDAS - 10);
    });

    it('busca por glob en todo el monorepo', () => {
      const manifests = measure('globFiles **/package.json', LIMIT.targets, () => globFiles(ws, ['**/package.json']));

      // Uno por lambda, web y paquete, más el de la raíz.
      expect(manifests).toHaveLength(LAMBDAS + WEBS + 2);
    });
  });

  describe('proyecto ts-morph', () => {
    it('abre los 200 handlers y encuentra el export de cada uno', () => {
      const plan = new ChangePlan(root);
      const files = resolveTargets(ws, 'handlers');
      const ts = measure('openTsProject (200 handlers)', LIMIT.project, () => openTsProject(plan, files));

      expect(ts.sourceFiles).toHaveLength(LAMBDAS);
      expect(ts.relPath(ts.sourceFiles[0] as (typeof ts.sourceFiles)[number])).toBe(files[0]);

      const withoutHandler = measure('buscar el handler en 200 archivos', LIMIT.project, () =>
        ts.sourceFiles.filter(
          (file) => file.getVariableDeclaration('handler') === undefined && file.getFunction('handler') === undefined,
        ),
      );
      expect(withoutHandler.map((file) => ts.relPath(file))).toEqual([]);
      // Abrir y consultar no cambia nada.
      expect(ts.stage()).toEqual([]);
      expect(plan.isEmpty()).toBe(true);
    });

    it('abre todo el código fuente (lambdas, webs y paquetes)', () => {
      const plan = new ChangePlan(root);
      const files = resolveTargets(ws, 'sources');
      const ts = measure(`openTsProject (${files.length} fuentes)`, LIMIT.project, () => openTsProject(plan, files));

      expect(ts.sourceFiles).toHaveLength(files.length);
      const imports = measure('contar imports de todo el código', LIMIT.project, () =>
        ts.sourceFiles.reduce((total, file) => total + file.getImportDeclarations().length, 0),
      );
      expect(imports).toBeGreaterThan(LAMBDAS * 2);
    });
  });

  describe('plan de cambios (solo core)', () => {
    it('calcula y pinta un cambio de texto en 200 archivos sin escribir', () => {
      const plan = new ChangePlan(root);
      const files = resolveTargets(ws, 'handlers');
      const before = plan.read(files[0] ?? '');

      const changed = measure('plan.update en 200 handlers', LIMIT.plan, () =>
        files.filter((file) => plan.update(file, (text) => text.replaceAll('jsonResponse', 'respuestaJson'))),
      );
      const rendered = measure('plan.render (dry-run con diffs)', LIMIT.plan, () => plan.render());
      const json = measure('plan.toJSON (200 diffs)', LIMIT.plan, () => plan.toJSON());

      expect(changed).toHaveLength(LAMBDAS);
      expect(rendered).toContain('~ modificar lambdas/account-archive/index.ts');
      expect(rendered).toContain('sin mostrar');
      expect(json.summary.modify).toBe(LAMBDAS);
      // Nada se ha escrito: un plan nuevo sigue leyendo lo de antes.
      expect(new ChangePlan(root).read(files[0] ?? '')).toBe(before);
    });

    it('aplica un cambio con ts-morph en 200 pruebas y la segunda pasada no cambia nada', () => {
      const files = resolveTargets(ws, 'tests');
      const addImport = (plan: ChangePlan): string[] => {
        const ts = openTsProject(plan, files);
        for (const file of ts.sourceFiles) {
          const vitest = file.getImportDeclaration('vitest');
          // Idempotente: solo se añade si todavía no está.
          if (vitest !== undefined && !vitest.getNamedImports().some((item) => item.getName() === 'vi')) {
            vitest.addNamedImport('vi');
          }
        }
        return ts.stage();
      };

      const first = new ChangePlan(root);
      const staged = measure('ts-morph: editar y preparar 200 pruebas', LIMIT.plan, () => addImport(first));
      const summary = measure('plan.apply (200 archivos)', LIMIT.plan, () => first.apply());

      expect(staged).toHaveLength(LAMBDAS);
      expect(summary.modify).toBe(LAMBDAS);
      expect(new ChangePlan(root).read(files[0] ?? '')).toContain(', vi }');

      const second = new ChangePlan(root);
      expect(addImport(second)).toEqual([]);
      expect(second.isEmpty()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Casos de escala de los comandos, lanzados como lo haría el usuario
  // (`runCommand`). Cada codemod comprueba: 1) cuántos archivos toca, 2) que
  // una segunda ejecución con --write dice «Sin cambios», 3) su umbral.
  // Ojo: comparten el monorepo y escriben, así que el ORDEN importa.
  // -------------------------------------------------------------------------
  describe('comandos', () => {
    interface PlanJson {
      applied: boolean;
      summary: { create: number; modify: number };
    }

    /** Lanza un comando, apunta cuánto tardó y exige código 0. */
    async function command(label: string, argv: string[]): Promise<Awaited<ReturnType<typeof runCommand>>> {
      const start = performance.now();
      const res = await runCommand(argv, { cwd: root });
      const ms = performance.now() - start;
      timings.push([label, ms, LIMIT.command]);
      expect(res.code, `${label}: ${res.stderr}`).toBe(0);
      expect(ms, `${label} tardó ${ms.toFixed(0)} ms (límite ${LIMIT.command} ms)`).toBeLessThan(LIMIT.command);
      return res;
    }

    /** Aplica un codemod con --write, comprueba cuántos archivos modifica y que repetirlo no cambia nada. */
    async function codemod(label: string, argv: string[], expected: Partial<PlanJson['summary']>): Promise<void> {
      const first = (await command(label, [...argv, '--write', '--json'])).json<PlanJson>();
      expect(first.summary, label).toMatchObject(expected);
      expect(first.applied, label).toBe(true);

      const again = await runCommand([...argv, '--write'], { cwd: root });
      expect(again.code, label).toBe(0);
      expect(again.stdout, `${label} (segunda pasada)`).toContain('Sin cambios');
    }

    const read = (relPath: string): string => new ChangePlan(root).read(relPath) ?? '';

    it('list lambdas --json devuelve las 200 lambdas', async () => {
      const res = await command('list lambdas --json', ['list', 'lambdas', '--json']);

      expect(res.json<{ name: string; hasTest: boolean }[]>()).toHaveLength(LAMBDAS);
    }, LIMIT.command);

    it('los find recorren los 200 handlers', async () => {
      const count = async (label: string, argv: string[]): Promise<number> =>
        (await command(label, [...argv, '--json'])).json<unknown[]>().length;

      // Un console.log por cada lambda de estilo "helper" y un buildMessage por cada "body".
      expect(await count('find text "console\\.log"', ['find', 'text', 'console\\.log'])).toBe(STYLE_COUNT);
      expect(await count('find function buildMessage', ['find', 'function', 'buildMessage'])).toBe(STYLE_COUNT);
      expect(
        await count('find import @boiled/shared', ['find', 'import', '@boiled/shared', '--target', 'handlers']),
      ).toBe(LAMBDAS);
      expect(await count('find call jsonResponse', ['find', 'call', 'jsonResponse', '--target', 'handlers'])).toBe(
        LAMBDAS,
      );
      expect(await count('find export handler', ['find', 'export', 'handler'])).toBe(LAMBDAS);
    }, LIMIT.command * 5);

    it('mod rename-function toca los handlers de estilo "body" y es idempotente', async () => {
      await codemod(
        'mod rename-function (435 fuentes)',
        ['mod', 'rename-function', '--from', 'buildMessage', '--to', 'buildGreeting'],
        { modify: STYLE_COUNT },
      );
    }, LIMIT.command * 2);

    it('mod add-import / remove-import / replace-import sobre 200 handlers son idempotentes', async () => {
      const sample = 'lambdas/user-create/index.ts';
      const before = read(sample);

      await codemod('mod add-import (200 handlers)', ['mod', 'add-import', '--module', 'node:path', '--default', 'path'], {
        modify: LAMBDAS,
      });
      expect(read(sample)).toContain("import path from 'node:path';");
      await codemod('mod remove-import (200 handlers)', ['mod', 'remove-import', '--module', 'node:path'], {
        modify: LAMBDAS,
      });
      // Añadir y quitar deja el archivo como estaba, línea en blanco incluida.
      expect(read(sample)).toBe(before);

      await codemod(
        'mod replace-import (200 handlers)',
        ['mod', 'replace-import', '--from', 'node:crypto', '--to', 'crypto', '--target', 'handlers'],
        { modify: STYLE_COUNT },
      );
    }, LIMIT.command * 6);

    it('mod wrap-handler envuelve los que faltan y deja intactos los ya envueltos', async () => {
      await codemod(
        'mod wrap-handler (200 handlers)',
        ['mod', 'wrap-handler', '--with', 'withLogging', '--from', '@boiled/shared'],
        { modify: LAMBDAS - STYLE_COUNT },
      );
    }, LIMIT.command * 2);

    it('mod add-test añade un it(...) a las 200 pruebas y es idempotente', async () => {
      await codemod('mod add-test (200 pruebas)', ['mod', 'add-test', '--name', 'responde 400 sin cuerpo'], {
        modify: LAMBDAS,
      });
    }, LIMIT.command * 2);

    it('mod replace-text toca solo los handlers con console.log', async () => {
      await codemod(
        'mod replace-text (435 fuentes)',
        ['mod', 'replace-text', '--pattern', 'console\\.log', '--replacement', 'console.info'],
        { modify: STYLE_COUNT },
      );
    }, LIMIT.command * 2);

    it('mod set-package-field toca todos los package.json de unidades', async () => {
      // 200 lambdas + 2 webs + el paquete shared. El de la raíz no se toca.
      await codemod(
        'mod set-package-field (203 package.json)',
        ['mod', 'set-package-field', '--path', 'scripts.build', '--value', 'tsc'],
        { modify: LAMBDAS + WEBS + 1 },
      );
    }, LIMIT.command * 2);

    it('new codemod + mod run recorren los 200 handlers', async () => {
      await command('new codemod', ['new', 'codemod', 'add-docs', '--write']);
      await codemod('mod run (200 handlers)', ['mod', 'run', '--script', 'codemods/add-docs.ts'], { modify: LAMBDAS });
    }, LIMIT.command * 3);

    it('mod replicate: un cambio hecho a mano en una lambda llega a las otras 199', async () => {
      interface ReplicaJson extends PlanJson {
        counts: { apply: number; done: number; skip: number };
        results: { file: string; status: string; reasons: string[] }[];
        examples: { file: string; status: string }[];
      }
      const others = LAMBDAS - 1;
      // El cambio se aprende comparando con git: el demo pasa a ser un repositorio con un commit.
      initGitRepo(root);
      const example = discoverLambdas(ws)[0];
      if (example === undefined) throw new Error('El demo no tiene lambdas.');
      const dir = `lambdas/${example.name}`;
      const edit = new ChangePlan(root);
      // A mano, en UNA lambda: un import, dos líneas al empezar el handler, una clave en package.json y un archivo nuevo.
      const handler = edit.read(`${dir}/index.ts`) ?? '';
      const edited = handler.replace(/^(export (?:const handler|async function handler)[^\n]*\{\n)/m, `$1  const startedAt = performance.now();\n  console.info('${example.name}: inicio', event.httpMethod, startedAt);\n`);
      expect(edited).not.toBe(handler);
      edit.modify(`${dir}/index.ts`, `import { performance } from 'node:perf_hooks';\n${edited}`);
      const pkg = JSON.parse(edit.read(`${dir}/package.json`) ?? '{}') as Record<string, unknown>;
      edit.modify(`${dir}/package.json`, `${JSON.stringify({ ...pkg, engines: { node: '>=22' } }, null, 2)}\n`);
      edit.create(`${dir}/README.md`, `# ${example.name}\n\nLambda del demo.\n`);
      edit.apply();

      const argv = [
        'mod', 'replicate',
        '--from', `${dir}/index.ts`, '--from', `${dir}/package.json`, '--from', `${dir}/README.md`,
        '--at', 'start', '--name', 'escala',
      ];
      const dry = (await command('mod replicate (dry-run, 3 archivos × 199)', [...argv, '--json'])).json<ReplicaJson>();
      expect(dry.applied).toBe(false);
      expect(dry.results.filter((result) => result.status === 'skip')).toEqual([]);
      expect(dry.counts).toEqual({ apply: others * 3, done: 0, skip: 0 });

      const written = (await command('mod replicate --write (3 archivos × 199)', [...argv, '--write', '--json'])).json<ReplicaJson>();
      expect(written.applied).toBe(true);
      expect(written.summary).toMatchObject({ create: others, modify: others * 2 });

      // El script guardado repite el resultado: segunda pasada, todo "ya aplicado".
      const again = (await command('mod run de la réplica (segunda pasada)', ['mod', 'run', '--script', 'codemods/escala.ts', '--write', '--json'])).json<ReplicaJson>();
      expect(again.counts).toEqual({ apply: 0, done: others * 3, skip: 0 });
      expect(again.summary).toMatchObject({ create: 0, modify: 0 });
      // Los tres archivos de ejemplo no son destino, pero se miran: aquí tienen el cambio.
      expect(again.examples.map((item) => item.status)).toEqual(['done', 'done', 'done']);
      // Y una tercera pasada sigue sin escribir nada (la idempotencia no se agota).
      const third = (await command('mod run de la réplica (tercera pasada)', ['mod', 'run', '--script', 'codemods/escala.ts', '--write', '--json'])).json<ReplicaJson>();
      expect(third.counts).toEqual({ apply: 0, done: others * 3, skip: 0 });

      const last = discoverLambdas(ws).at(-1);
      if (last === undefined) throw new Error('El demo no tiene lambdas.');
      expect(read(`lambdas/${last.name}/index.ts`)).toContain(`  console.info('${last.name}: inicio', event.httpMethod, startedAt);`);
      expect(read(`lambdas/${last.name}/index.ts`)).toContain(`import { performance } from 'node:perf_hooks';`);
      expect(read(`lambdas/${last.name}/README.md`)).toBe(`# ${last.name}\n\nLambda del demo.\n`);
      expect(JSON.parse(read(`lambdas/${last.name}/package.json`))).toMatchObject({ engines: { node: '>=22' } });
    }, LIMIT.command * 3);

    it('new lambda en un monorepo con 200 lambdas sigue siendo inmediato', async () => {
      const res = await command('new lambda (con 200 ya creadas)', ['new', 'lambda', 'zz-nueva', '--write', '--json']);

      expect(res.json<PlanJson>().summary.create).toBe(4);
      expect(discoverLambdas(ws)).toHaveLength(LAMBDAS + 1);
    }, LIMIT.command);

    it('tras todos los codemods el TypeScript sigue siendo sintácticamente válido', () => {
      const plan = new ChangePlan(root);
      const ts = openTsProject(plan, resolveTargets(ws, 'sources'));
      const program = ts.project.getProgram();
      const problems = ts.sourceFiles.flatMap((file) =>
        program.getSyntacticDiagnostics(file).map((item) => `${ts.relPath(file)}: ${String(item.getMessageText())}`),
      );

      expect(problems).toEqual([]);
    }, LIMIT.project);

    // Compilar y ejecutar las pruebas del demo necesita sus dependencias instaladas;
    // se comprueba a mano en la prueba de humo (tsc + vitest sobre el demo).
    it.todo('las pruebas generadas siguen pasando tras aplicar los codemods (requiere yarn install en el monorepo de demostración)');
  });
});
