import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileChange } from '../../core/replicate/git.ts';
import type { ReplicaResult } from '../../core/replicate/run.ts';
import { commitAll, createTempMonorepo, gitIn, initGitRepo, runCommand, type TempMonorepo, type TempMonorepoOptions } from '../../testing/index.ts';
import { defaultScriptName, describeLearned } from './replicate.ts';

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['mod', 'replicate', ...argv], { cwd: repo.root });
const runScript = (...argv: string[]) => runCommand(['mod', 'run', ...argv], { cwd: repo.root });

const HANDLER = 'lambdas/user-create/index.ts';
const TEST = 'lambdas/user-create/index.test.ts';
const SCRIPT = 'codemods/replica-user-create-index.ts';
const OTHERS = ['order-list', 'user-delete', 'user-get'];

/** Monorepo temporal con git y un primer commit. */
function setup(options: TempMonorepoOptions = {}): void {
  repo = createTempMonorepo({ lambdas: ['order-list', 'user-create', 'user-delete', 'user-get'], ...options });
  initGitRepo(repo.root);
}

/** Edita un archivo a mano (sin commit), como haría una persona. */
function edit(relPath: string, change: (text: string) => string): void {
  const before = repo.read(relPath);
  const after = change(before);
  if (after === before) throw new Error(`La edición de prueba no cambia ${relPath}.`);
  repo.write(relPath, after);
}

/** El cambio de ejemplo de casi todas las pruebas: un campo nuevo en la respuesta, con el nombre de la lambda. */
const addField = (text: string): string => text.replace(`path: event.path });`, `path: event.path, service: 'svc-user-create' });`);

interface ReplicateJson {
  dryRun: boolean;
  applied: boolean;
  summary: Record<string, number>;
  changes: { kind: string; path: string; diff: string }[];
  script: string;
  patterns: { example: string; targets: string; pattern: string; matched: number; selected: number }[];
  counts: { apply: number; done: number; skip: number };
  results: ReplicaResult[];
}

beforeEach(() => setup());
afterEach(() => repo.cleanup());

describe('mod replicate', () => {
  it('por defecto aprende, guarda el script y solo simula los destinos', async () => {
    edit(HANDLER, addField);
    const example = repo.read(HANDLER);
    const target = repo.read('lambdas/order-list/index.ts');

    const res = await run('--from', HANDLER);
    expect(res.code).toBe(0);
    expect(res.stderr).toBe('');
    expect(res.stdout).toContain(`Aprendido de ${HANDLER} (comparado con HEAD): 1 paso (1 por anclas de texto).`);
    expect(res.stdout).toContain('Nombre del ejemplo: "user-create" (3 apariciones convertidas en marcadores).');
    expect(res.stdout).toContain(`Script guardado: ${SCRIPT}`);
    expect(res.stdout).toContain('Patrón lambdas/*/index.ts: 3 archivos sin contar el ejemplo.');
    expect(res.stdout).toContain('~ modificar lambdas/order-list/index.ts');
    expect(res.stdout).toContain(`+  return jsonResponse(200, { lambda: 'order-list', path: event.path, service: 'svc-order-list' });`);
    expect(res.stdout).toContain('Simulación (dry-run): 3 modificados. No se escribió nada.');
    expect(res.stdout).toContain('Resultado en 3 destinos: 3 se aplicarían, 0 ya aplicados, 0 no aplican.');
    expect(res.stdout).toContain(`Para aplicar: yarn boiled mod run --script ${SCRIPT} --write`);

    // Ningún destino cambia; el ejemplo tampoco. Lo único que se escribe es el script.
    expect(repo.read('lambdas/order-list/index.ts')).toBe(target);
    expect(repo.read(HANDLER)).toBe(example);
    expect(gitIn(repo.root, 'status', '--porcelain')).toBe(` M ${HANDLER}\n?? codemods/`.trim());
    expect(repo.read(SCRIPT)).toContain(`targets: 'lambdas/{name}/index.ts',`);
  });

  it('con --write aplica a todos los hermanos con el nombre de cada uno, y es idempotente', async () => {
    edit(HANDLER, addField);
    const example = repo.read(HANDLER);
    const res = await run('--from', HANDLER, '--write', '--summary');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Hecho: 3 modificados.');
    expect(res.stdout).toContain('Resultado en 3 destinos: 3 aplicados, 0 ya aplicados, 0 no aplican.');
    expect(res.stdout).toContain('yarn typecheck && yarn test');
    for (const name of OTHERS) {
      expect(repo.read(`lambdas/${name}/index.ts`)).toContain(`{ lambda: '${name}', path: event.path, service: 'svc-${name}' }`);
    }
    expect(repo.read(HANDLER)).toBe(example);

    const again = await run('--from', HANDLER, '--write');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Script ya guardado, sin cambios');
    expect(again.stdout).toContain('Sin cambios: todo estaba ya al día.');
    expect(again.stdout).toContain('Resultado en 3 destinos: 0 aplicados, 3 ya aplicados, 0 no aplican.');
  });

  it('el script guardado, ejecutado con mod run, da exactamente el mismo resultado', async () => {
    edit(HANDLER, addField);
    const learned = (await run('--from', HANDLER, '--json')).json<ReplicateJson>();
    const replayed = await runScript('--script', SCRIPT, '--json');
    expect(replayed.code).toBe(0);
    const again = replayed.json<ReplicateJson>();
    expect(again.changes).toEqual(learned.changes);
    expect(again.results).toEqual(learned.results);
    expect(again.counts).toEqual({ apply: 3, done: 0, skip: 0 });

    // --target y --arg son de los codemods: con una réplica se avisa y se ignoran.
    const ignored = await runScript('--script', SCRIPT, '--target', 'tests', '--arg', 'x', '--json');
    expect(ignored.stderr).toContain('una réplica no usa --arg');
    expect(ignored.stderr).toContain('--target se ignora');
    expect(ignored.json<ReplicateJson>().results).toEqual(learned.results);

    // Y aplica, también más tarde y con el ejemplo ya confirmado en git.
    commitAll(repo.root, 'ejemplo');
    const written = await runScript('--script', SCRIPT, '--write', '--filter', 'order-*');
    expect(written.stdout).toContain('Patrón lambdas/*/index.ts: 3 archivos sin contar el ejemplo; 1 tras --filter.');
    expect(written.stdout).toContain('Hecho: 1 modificado.');
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`service: 'svc-order-list'`);
    expect(repo.read('lambdas/user-get/index.ts')).not.toContain('service');
  });

  it('el script se puede abrir y retocar: lo que se ejecuta es lo que dice el archivo', async () => {
    edit(HANDLER, addField);
    await run('--from', HANDLER, '--only-script');
    // Se retoca a mano: otro prefijo, y un comodín para que no dependa del código 200.
    const edited = repo
      .read(SCRIPT)
      .replaceAll(`service: 'svc-{{name-kebab}}'`, `service: 'api-{{NAME_CONST}}'`)
      .replaceAll('jsonResponse(200,', 'jsonResponse({{1}},');
    repo.write('codemods/retocado.ts', edited);
    repo.write('lambdas/user-get/index.ts', repo.read('lambdas/user-get/index.ts').replace('jsonResponse(200,', 'jsonResponse(202,'));

    const res = await runScript('--script', 'codemods/retocado.ts', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('3 aplicados');
    expect(repo.read('lambdas/user-get/index.ts')).toContain(`return jsonResponse(202, { lambda: 'user-get', path: event.path, service: 'api-USER_GET' });`);
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`service: 'api-ORDER_LIST'`);

    // Un retoque que rompe la forma se explica y no toca nada.
    repo.write('codemods/roto.ts', edited.replace(/find: \[[^\]]*\],/, ''));
    const broken = await runScript('--script', 'codemods/roto.ts', '--write');
    expect(broken.code).toBe(1);
    expect(broken.stderr).toMatch(/La réplica ".*codemods\/roto\.ts" no es válida: el paso 1 de files\[0\] necesita "find"/);
    expect(repo.read('lambdas/user-delete/index.ts')).toContain("service: 'api-USER_DELETE'");
  });

  it('--filter acota los destinos', async () => {
    edit(HANDLER, addField);
    const res = await run('--from', HANDLER, '--filter', 'user-*', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('3 archivos sin contar el ejemplo; 2 tras --filter.');
    expect(repo.read('lambdas/user-get/index.ts')).toContain(`service: 'svc-user-get'`);
    expect(repo.read('lambdas/order-list/index.ts')).not.toContain('service');

    const none = await run('--from', HANDLER, '--filter', 'lambdas/nada-*');
    expect(none.code).toBe(1);
    expect(none.stderr).toContain('Ningún destino pasa el filtro.');
  });

  it('--json produce JSON válido con el informe por destino', async () => {
    edit(HANDLER, addField);
    repo.write('lambdas/user-get/index.ts', repo.read('lambdas/user-get/index.ts').replace('event.path', 'event.resource'));
    const res = await run('--from', HANDLER, '--json');
    expect(res.code).toBe(0);
    const data = res.json<ReplicateJson>();
    expect(data.dryRun).toBe(true);
    expect(data.applied).toBe(false);
    expect(data.summary['modify']).toBe(2);
    expect(data.script).toBe(SCRIPT);
    expect(data.patterns).toEqual([{ example: HANDLER, targets: 'lambdas/{name}/index.ts', pattern: 'lambdas/*/index.ts', matched: 3, selected: 3 }]);
    expect(data.counts).toEqual({ apply: 2, done: 0, skip: 1 });
    expect(data.results).toEqual([
      { file: 'lambdas/order-list/index.ts', example: HANDLER, name: 'order-list', status: 'apply', reasons: [], notes: [] },
      { file: 'lambdas/user-delete/index.ts', example: HANDLER, name: 'user-delete', status: 'apply', reasons: [], notes: [] },
      {
        file: 'lambdas/user-get/index.ts',
        example: HANDLER,
        name: 'user-get',
        status: 'skip',
        reasons: [`ancla no encontrada: no está la línea «return jsonResponse(200, { lambda: 'user-get', path: event.path });»`],
        notes: [],
      },
    ]);
  });

  it('ancla ambigua o ausente: el destino queda intacto; otra sangría no es un obstáculo', async () => {
    // order-list repite la línea que cambia; user-get no la tiene; user-delete usa tabuladores.
    const twice = repo.read('lambdas/order-list/index.ts') + `\nexport const copia = (event: { path: string }) => {\n  return jsonResponse(200, { lambda: 'order-list', path: event.path });\n};\n`;
    repo.write('lambdas/order-list/index.ts', twice);
    const missing = repo.read('lambdas/user-get/index.ts').replace('path: event.path', 'resource: event.resource');
    repo.write('lambdas/user-get/index.ts', missing);
    const tabbed = repo.read('lambdas/user-delete/index.ts').replaceAll('  ', '\t');
    repo.write('lambdas/user-delete/index.ts', tabbed);
    commitAll(repo.root, 'variantes');
    // El cambio: la línea del return pasa a ser un bloque de tres líneas.
    edit(HANDLER, (text) =>
      text.replace(
        `  return jsonResponse(200, { lambda: 'user-create', path: event.path });`,
        `  const body = { lambda: 'user-create', path: event.path };\n  if (event.path === '') {\n    console.warn('user-create: sin ruta');\n  }\n  return jsonResponse(200, body);`,
      ),
    );

    const res = await run('--from', HANDLER, '--text-only', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Resultado en 3 destinos: 1 aplicado, 0 ya aplicados, 2 no aplican.');
    expect(res.stdout).toMatch(/1 × ancla ambigua: el bloque «return jsonResponse\(200, \{ lambda: '<nombre>', path: event\.path \}\);» aparece 2 veces \(líneas \d+, \d+\)\n\s+lambdas\/order-list\/index\.ts/);
    expect(res.stdout).toMatch(/1 × ancla no encontrada: no está la línea «return jsonResponse.*»\n\s+lambdas\/user-get\/index\.ts/);
    expect(repo.read('lambdas/order-list/index.ts')).toBe(twice);
    expect(repo.read('lambdas/user-get/index.ts')).toBe(missing);
    // El destino con tabuladores recibe el bloque con SUS tabuladores, un nivel más para lo anidado.
    expect(repo.read('lambdas/user-delete/index.ts')).toContain(
      `\tconst body = { lambda: 'user-delete', path: event.path };\n\tif (event.path === '') {\n\t\tconsole.warn('user-delete: sin ruta');\n\t}\n\treturn jsonResponse(200, body);\n`,
    );

    const again = await run('--from', HANDLER, '--text-only', '--write');
    expect(again.stdout).toContain('0 aplicados, 1 ya aplicado, 2 no aplican.');
  });

  it('conserva CRLF y BOM de cada destino', async () => {
    repo.cleanup();
    setup({ eol: '\r\n' });
    repo.write('lambdas/user-get/index.ts', `﻿${repo.read('lambdas/user-get/index.ts')}`);
    repo.write('lambdas/user-delete/index.ts', repo.read('lambdas/user-delete/index.ts').replaceAll('\r\n', '\n'));
    commitAll(repo.root, 'variado');
    edit(HANDLER, addField);

    const res = await run('--from', HANDLER, '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('3 aplicados');
    const crlf = repo.read('lambdas/order-list/index.ts');
    expect(crlf).toContain(`service: 'svc-order-list' });\r\n`);
    expect(crlf.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    const bom = repo.read('lambdas/user-get/index.ts');
    expect(bom.startsWith('﻿import')).toBe(true);
    expect(bom).toContain(`service: 'svc-user-get' });\r\n`);
    expect(repo.read('lambdas/user-delete/index.ts')).not.toContain('\r');
  });

  it.each([
    [[], 2, 'Falta la opción obligatoria --from'],
    [['--from', HANDLER, '--base', 'HEAD', '--commit', 'HEAD'], 2, '--base y --commit no se pueden usar a la vez'],
    [['--from', HANDLER, '--name', 'Mi Script'], 2, 'réplica'],
    [['--from', HANDLER, '--at', 'medio'], 2, '--at "medio" no es válido'],
    [['--from', HANDLER, '--from', TEST, '--to', 'lambdas/*/index.ts'], 2, 'uno por cada --from'],
    [['--from', 'lambdas/no-existe/index.ts'], 1, 'No existe el archivo de ejemplo "lambdas/no-existe/index.ts"'],
    [['--from', HANDLER], 1, 'no tiene cambios que replicar'],
    [['--from', HANDLER, '--base', 'rama-inventada'], 1, '--base "rama-inventada" no existe'],
    [['--from', '../fuera.ts'], 1, 'se sale del directorio de trabajo'],
  ])('rechaza %j', async (argv, code, message) => {
    const res = await run(...argv, '--write');
    expect(res.code).toBe(code);
    expect(res.stderr).toContain(message);
    expect(gitIn(repo.root, 'status', '--porcelain')).toBe('');
  });

  it('sin git explica qué hace falta', async () => {
    repo.cleanup();
    repo = createTempMonorepo({ lambdas: ['a-one', 'b-two'] });
    repo.write('lambdas/a-one/index.ts', addField(repo.read('lambdas/a-one/index.ts')).replace('user-create', 'a-one'));
    const res = await run('--from', 'lambdas/a-one/index.ts');
    expect(res.code).toBe(1);
    expect(res.stderr).toContain('no es un repositorio de git');
    expect(repo.exists('codemods')).toBe(false);
  });

  it('acepta la ruta del ejemplo desde el directorio actual', async () => {
    edit(HANDLER, addField);
    const res = await runCommand(['mod', 'replicate', '--from', 'index.ts'], { cwd: repo.path('lambdas/user-create') });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`Aprendido de ${HANDLER}`);
  });
});

describe('mod replicate: de dónde sale el cambio', () => {
  it('--base compara con otra referencia y --commit toma el cambio de un commit', async () => {
    edit(HANDLER, addField);
    const sha = commitAll(repo.root, 'campo service');
    edit(HANDLER, (text) => text.replace('jsonResponse(200', 'jsonResponse(202'));
    commitAll(repo.root, 'estado 202');

    // Sin cambios pendientes, HEAD no tiene nada que aprender…
    expect((await run('--from', HANDLER)).stderr).toContain('no tiene cambios que replicar');
    // …pero --commit toma justo lo que hizo aquel commit (y no el 202 posterior).
    const fromCommit = await run('--from', HANDLER, '--commit', sha, '--name', 'solo-service', '--write');
    expect(fromCommit.code).toBe(0);
    expect(fromCommit.stdout).toContain(`comparado con el commit ${sha}`);
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`return jsonResponse(200, { lambda: 'order-list', path: event.path, service: 'svc-order-list' });`);
    expect(repo.read('codemods/solo-service.ts')).toContain(`--commit ${sha}`);

    // --base HEAD~2 ve los dos commits juntos; los destinos (ya con "service") no tienen la línea base: no aplica.
    gitIn(repo.root, 'checkout', '--quiet', '--', 'lambdas/order-list', 'lambdas/user-delete', 'lambdas/user-get');
    const fromBase = await run('--from', HANDLER, '--base', 'HEAD~2', '--name', 'los-dos', '--write');
    expect(fromBase.code).toBe(0);
    expect(fromBase.stdout).toContain('comparado con HEAD~2');
    expect(repo.read('lambdas/user-get/index.ts')).toContain(`return jsonResponse(202, { lambda: 'user-get', path: event.path, service: 'svc-user-get' });`);
  });

  it('readFileChange distingue archivo nuevo, cambio de commit y commit sin el archivo', () => {
    const first = gitIn(repo.root, 'rev-parse', 'HEAD');
    repo.write('lambdas/user-create/NOTAS.md', '# notas\n');
    expect(readFileChange(repo.root, 'lambdas/user-create/NOTAS.md')).toEqual({ before: undefined, after: '# notas\n', against: 'HEAD' });
    const added = commitAll(repo.root, 'notas');
    expect(readFileChange(repo.root, 'lambdas/user-create/NOTAS.md', { commit: added }).before).toBeUndefined();
    expect(() => readFileChange(repo.root, 'lambdas/user-create/NOTAS.md', { commit: first })).toThrow(/no existe en el commit/);
    // El primer commit no tiene padre: todo lo que trae es nuevo.
    expect(readFileChange(repo.root, HANDLER, { commit: first }).before).toBeUndefined();
    expect(() => readFileChange(repo.root, HANDLER, { base: '--upload-pack=x' })).toThrow(/no es una referencia de git válida/);
  });

  it('un archivo nuevo se crea en cada directorio hermano, sin pisar los que ya existen', async () => {
    repo.write('lambdas/user-create/README.md', '# user-create\n\nLambda `userCreate` (USER_CREATE).\n');
    repo.write('lambdas/user-get/README.md', '# Ya escrito a mano\n');
    const res = await run('--from', 'lambdas/user-create/README.md', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('(no existe en HEAD: es un archivo nuevo): archivo nuevo (2 líneas).');
    expect(res.stdout).toContain('Patrón lambdas/*/README.md: 3 destinos sin contar el ejemplo.');
    expect(res.stdout).toContain('Hecho: 2 creados.');
    expect(res.stdout).toContain('1 × el archivo ya existe con otro contenido (con --force se sobrescribe)');
    expect(repo.read('lambdas/order-list/README.md')).toBe('# order-list\n\nLambda `orderList` (ORDER_LIST).\n');
    expect(repo.read('lambdas/user-get/README.md')).toBe('# Ya escrito a mano\n');
    // No se crean en webs ni en packages.
    expect(repo.exists('packages/shared/README.md')).toBe(false);

    const again = await run('--from', 'lambdas/user-create/README.md', '--write');
    expect(again.stdout).toContain('0 aplicados, 2 ya aplicados, 1 no aplica.');
    const forced = await run('--from', 'lambdas/user-create/README.md', '--write', '--force');
    expect(forced.stdout).toContain('1 aplicado, 2 ya aplicados, 0 no aplican.');
    expect(repo.read('lambdas/user-get/README.md')).toBe('# user-get\n\nLambda `userGet` (USER_GET).\n');
  });
});

describe('mod replicate: patrón, nombres y opciones', () => {
  it('--to sustituye el patrón deducido', async () => {
    edit(HANDLER, addField);
    const res = await run('--from', HANDLER, '--to', 'lambdas/{name}/index.ts', '--filter', '!user-get', '--write');
    expect(res.code).toBe(0);
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`service: 'svc-order-list'`);
    expect(repo.read('lambdas/user-get/index.ts')).not.toContain('service');

    // Un glob parcial no dice cuál es el nombre: se avisa y el texto va tal cual (aquí, no casa con nadie).
    const partial = await run('--from', HANDLER, '--to', 'lambdas/user-g*/index.ts', '--name', 'parcial');
    expect(partial.stderr).toContain('no se sabe qué parte de --to "lambdas/user-g*/index.ts" es el nombre');
    expect(partial.stdout).toContain('Patrón lambdas/user-g*/index.ts: 1 archivo sin contar el ejemplo.');
    expect(partial.code).toBe(1);
    expect(partial.stderr).toContain('El cambio no aplica en ningún destino');

    const nothing = await run('--from', HANDLER, '--to', 'servicios/*/index.ts', '--name', 'nada');
    expect(nothing.code).toBe(1);
    expect(nothing.stderr).toContain('El patrón "servicios/*/index.ts" no casa con ningún archivo aparte del ejemplo');
  });

  it('--no-names copia el texto tal cual', async () => {
    edit(HANDLER, (text) => text.replace(`import { jsonResponse }`, `// Revisado en la auditoría de user-create.\nimport { jsonResponse }`));
    const res = await run('--from', HANDLER, '--no-names', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).not.toContain('Nombre del ejemplo');
    expect(repo.read('lambdas/order-list/index.ts')).toContain('// Revisado en la auditoría de user-create.\nimport { jsonResponse }');
    expect(repo.read(SCRIPT)).toContain('Los nombres NO se generalizan');
    expect(repo.read(SCRIPT)).not.toContain('{{name-kebab}}');
  });

  it('varios --from van juntos: si el handler no aplica en un destino, su prueba tampoco se toca', async () => {
    edit(HANDLER, addField);
    edit(TEST, (text) =>
      text.replace(`path: '/user-create' });\n  });`, `path: '/user-create', service: 'svc-user-create' });\n  });`),
    );
    // user-get es distinto: su handler no tiene la línea que cambia.
    repo.write('lambdas/user-get/index.ts', repo.read('lambdas/user-get/index.ts').replace('path: event.path', 'ruta: event.path'));
    const testBefore = repo.read('lambdas/user-get/index.test.ts');

    const res = await run('--from', HANDLER, '--from', TEST, '--name', 'add-service', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Patrón lambdas/*/index.ts: 3 archivos');
    expect(res.stdout).toContain('Patrón lambdas/*/index.test.ts: 3 archivos');
    expect(res.stdout).toContain('Resultado en 6 destinos: 4 aplicados, 0 ya aplicados, 2 no aplican.');
    expect(res.stdout).toContain('va junto a lambdas/<nombre>/index.ts, que no aplica');
    expect(repo.read('lambdas/user-get/index.test.ts')).toBe(testBefore);
    expect(repo.read('lambdas/order-list/index.test.ts')).toContain(`{ lambda: 'order-list', path: '/order-list', service: 'svc-order-list' }`);
    expect(repo.read('codemods/add-service.ts')).toContain('  together: true,');
  });

  it('package.json y tsconfig.json se replican clave a clave', async () => {
    edit('lambdas/user-create/package.json', (text) => {
      const pkg = JSON.parse(text) as { main?: string; scripts: Record<string, string>; engines?: unknown };
      delete pkg.main;
      pkg.scripts = { typecheck: pkg.scripts['typecheck'] ?? '', lint: 'eslint lambdas/user-create', test: `${pkg.scripts['test']} --passWithNoTests` };
      pkg.engines = { node: '>=22' };
      return `${JSON.stringify(pkg, null, 2)}\n`;
    });
    edit('lambdas/user-create/tsconfig.json', (text) => text.replace('"."', '".",\n    "../../types"'));
    // Un destino con el script de pruebas personalizado y otro con sangría de tabuladores.
    repo.write('lambdas/user-get/package.json', repo.read('lambdas/user-get/package.json').replace('lambdas/user-get/"', 'lambdas/user-get/ --coverage"'));
    repo.write('lambdas/order-list/package.json', repo.read('lambdas/order-list/package.json').replaceAll('  ', '\t'));

    const res = await run('--from', 'lambdas/user-create/package.json', '--from', 'lambdas/user-create/tsconfig.json', '--name', 'json', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Aprendido de lambdas/user-create/package.json (comparado con HEAD): 4 claves de JSON.');
    expect(res.stdout).toContain('Aprendido de lambdas/user-create/tsconfig.json (comparado con HEAD): 1 clave de JSON.');
    expect(res.stdout).toContain('"scripts.test" vale "vitest run --root ../.. lambdas/<nombre>/ --coverage" y en el ejemplo valía');

    const pkg = JSON.parse(repo.read('lambdas/order-list/package.json')) as Record<string, unknown>;
    expect(pkg['main']).toBeUndefined();
    expect(pkg['engines']).toEqual({ node: '>=22' });
    expect(pkg['scripts']).toEqual({
      typecheck: 'tsc -p tsconfig.json --noEmit',
      lint: 'eslint lambdas/order-list',
      test: 'vitest run --root ../.. lambdas/order-list/ --passWithNoTests',
    });
    expect(repo.read('lambdas/order-list/package.json')).toContain('\n\t"scripts": {\n\t\t"typecheck"');
    expect(JSON.parse(repo.read('lambdas/order-list/tsconfig.json'))).toEqual({ extends: '../../tsconfig.base.json', include: ['.', '../../types'] });
    // user-get no aplica en package.json, y su tsconfig.json va con él.
    expect(repo.read('lambdas/user-get/package.json')).toContain('--coverage"');
    expect(JSON.parse(repo.read('lambdas/user-get/tsconfig.json'))).toEqual({ extends: '../../tsconfig.base.json', include: ['.'] });
    expect(repo.read('codemods/json.ts')).toContain(`{ op: 'delete', path: ['main'], was: 'index.ts' },`);
  });

  it('.tsx: el nombre del componente varía junto con su carpeta', async () => {
    repo.cleanup();
    setup({ web: { components: [{ name: 'Badge', props: 'label:string' }, { name: 'UserCard', props: 'name:string,email?:string' }] } });
    const badge = 'webs/admin/src/components/Badge/Badge.tsx';
    edit(badge, (text) =>
      text
        .replace('label: string;', 'label: string;\n  /** Clase CSS extra. */\n  className?: string;')
        .replace('<div data-testid="Badge">', '<div className="badge" data-testid="Badge">'),
    );
    const res = await run('--from', badge, '--write');
    expect(res.stdout).toContain('Patrón webs/admin/src/components/*/*.tsx: 1 archivo sin contar el ejemplo.');
    expect(res.stderr).toContain('"Badge" es un nombre de una sola palabra');
    const card = repo.read('webs/admin/src/components/UserCard/UserCard.tsx');
    // El miembro nuevo cabe; pero la línea del JSX es distinta ({name} en vez de {label}): todo o nada.
    expect(res.stdout).toContain('1 no aplica');
    expect(card).not.toContain('className');

    // Solo con el cambio de la interfaz sí aplica.
    gitIn(repo.root, 'checkout', '--quiet', '--', badge);
    edit(badge, (text) => text.replace('label: string;', 'label: string;\n  className?: string;'));
    const second = await run('--from', badge, '--name', 'class-name', '--write');
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('1 aplicado');
    expect(repo.read('webs/admin/src/components/UserCard/UserCard.tsx')).toContain('  email?: string;\n  className?: string;\n}');
    expect(repo.read('codemods/class-name.ts')).toContain(`in: '{{NamePascal}}Props',`);
  });

  it('una posición que en el ejemplo es ambigua se avisa, y --at la desempata', async () => {
    const twoLines = 'lambdas/user-get/index.ts';
    repo.write(twoLines, repo.read(twoLines).replace('  return jsonResponse', `  const started = Date.now();\n  return jsonResponse`));
    commitAll(repo.root, 'user-get con dos sentencias');
    edit(HANDLER, (text) => text.replace('  return jsonResponse', `  console.info('user-create: inicio', event.path);\n  return jsonResponse`));

    const ambiguous = await run('--from', HANDLER);
    expect(ambiguous.stderr).toContain('«al principio» (start) y «antes del return final» (before-return) de handler son el mismo sitio');
    expect(ambiguous.stdout).toContain('2 se aplicarían, 0 ya aplicados, 1 no aplica.');
    expect(ambiguous.stdout).toContain('posición ambigua');

    // El script anterior nadie lo ha tocado: se regenera sin pedir --force.
    const chosen = await run('--from', HANDLER, '--at', 'start', '--write');
    expect(chosen.stderr).toBe('');
    expect(chosen.stdout).toContain(`Script actualizado: ${SCRIPT}`);
    expect(chosen.stdout).toContain('3 aplicados');
    expect(repo.read(twoLines)).toContain(`=> {\n  console.info('user-get: inicio', event.path);\n  const started = Date.now();\n  return jsonResponse`);
    expect(repo.read(SCRIPT)).toContain(`at: 'start',`);
  });

  it('--only-script solo guarda el script, y un script retocado no se pisa sin --force', async () => {
    edit(HANDLER, addField);
    const only = await run('--from', HANDLER, '--only-script', '--write');
    expect(only.code).toBe(0);
    expect(only.stdout).toContain(`Script guardado: ${SCRIPT}`);
    expect(only.stdout).toContain('sin calcular destinos');
    expect(repo.read('lambdas/order-list/index.ts')).not.toContain('service');
    const asJson = (await run('--from', HANDLER, '--only-script', '--json')).json<{ script: string; saved: string; replica: { kind: string } }>();
    expect(asJson).toMatchObject({ script: SCRIPT, saved: 'unchanged', replica: { kind: 'replica' } });

    // La persona lo retoca; después cambia el ejemplo y repite el comando.
    repo.write(SCRIPT, repo.read(SCRIPT).replace('svc-', 'servicio-'));
    edit(HANDLER, (text) => text.replace('svc-user-create', 'api-user-create'));
    const blocked = await run('--from', HANDLER, '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain(`El script "${SCRIPT}" ya existe con otro contenido`);
    expect(blocked.stderr).toContain('--name <otro-nombre>');
    expect(repo.read(SCRIPT)).toContain('servicio-');
    expect(repo.read('lambdas/order-list/index.ts')).not.toContain('service');

    const forced = await run('--from', HANDLER, '--write', '--force');
    expect(forced.code).toBe(0);
    expect(forced.stdout).toContain(`Script actualizado: ${SCRIPT}`);
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`service: 'api-order-list'`);
  });

  it('--text-only aprende el mismo cambio solo con anclas de texto', async () => {
    edit(HANDLER, (text) => text.replace('  return jsonResponse', `  console.info('user-create: inicio', event.path);\n  return jsonResponse`));
    const res = await run('--from', HANDLER, '--text-only', '--write');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('1 paso (1 por anclas de texto)');
    expect(res.stdout).toContain('3 aplicados');
    expect(repo.read(SCRIPT)).toContain('// Ancla: líneas de justo encima (no cambian).');
    expect(repo.read(SCRIPT)).toContain('--text-only');
  });

  it('los motivos iguales se agrupan aunque los nombres de los destinos midan distinto', async () => {
    // Regresión (demo de 150 lambdas): la cita se recortaba ANTES de neutralizar el nombre,
    // y un mismo motivo salía partido en una docena de grupos según la longitud del nombre.
    repo.cleanup();
    setup({ lambdas: ['ab-c', 'notification-preferences-update', 'user-create', 'user-get'] });
    const long = (name: string): string =>
      `  return jsonResponse(200, { lambda: '${name}', path: event.path, description: 'respuesta de ${name} con un texto bastante largo para pasar del recorte' });`;
    for (const name of ['ab-c', 'notification-preferences-update', 'user-create']) {
      const file = `lambdas/${name}/index.ts`;
      repo.write(file, repo.read(file).replace(/^  return jsonResponse.*$/m, long(name)));
    }
    commitAll(repo.root, 'líneas largas');
    edit(HANDLER, (text) => text.replace('con un texto bastante largo', 'con un texto larguísimo'));
    // Dos destinos ya no tienen esa línea (y user-get nunca la tuvo): un solo motivo, un solo grupo.
    for (const name of ['ab-c', 'notification-preferences-update']) {
      const file = `lambdas/${name}/index.ts`;
      repo.write(file, repo.read(file).replace('event.path', 'event.resource'));
    }
    const res = await run('--from', HANDLER);
    expect(res.stdout).toContain('0 se aplicarían, 0 ya aplicados, 3 no aplican.');
    expect(res.stdout).toContain(`  3 × ancla no encontrada: no está la línea «return jsonResponse(200, { lambda: '<nombre>', path: event.path, description: 'respuesta …»`);
    expect(res.stdout.match(/ × /g)).toHaveLength(1);
    expect(res.code).toBe(1);
    // En --json el motivo va entero y con el nombre real.
    const json = (await run('--from', HANDLER, '--json')).json<ReplicateJson>();
    expect(json.results[0]?.reasons[0]).toContain(`description: 'respuesta de ab-c con un texto bastante largo para pasar del recorte' });»`);
  });

  it('nombres de script y resúmenes', () => {
    expect(defaultScriptName('lambdas/user-create/index.ts', 'user-create')).toBe('replica-user-create-index');
    expect(defaultScriptName('lambdas/user-create/index.test.ts', 'user-create')).toBe('replica-user-create-index-test');
    expect(defaultScriptName('webs/admin/src/components/UserCard/UserCard.tsx', 'UserCard')).toBe('replica-user-card');
    expect(defaultScriptName('lambdas/user-create/index.ts', undefined)).toBe('replica-user-create-index');
    expect(
      describeLearned({
        example: 'a',
        targets: 'b',
        steps: [
          { kind: 'import', module: 'm', named: ['a'] },
          { kind: 'insert', in: 'f', at: 'start', put: ['x'] },
          { kind: 'delete', find: ['y'] },
          { kind: 'replace', find: ['y'], put: ['z'] },
        ],
      }),
    ).toBe('4 pasos (1 import, 1 por posición, 2 por anclas de texto)');
  });
});
