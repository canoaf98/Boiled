import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileChange } from '../../core/replicate/git.ts';
import type { ReplicaResult } from '../../core/replicate/run.ts';
import { commitAll, createTempMonorepo, gitIn, initGitRepo, runCommand, type TempMonorepo, type TempMonorepoOptions } from '../../testing/index.ts';
import path from 'node:path';
import { unsafeTargetsReason } from '../../core/replicate/pattern.ts';
import { defaultScriptName, describeLearned, resolveExamplePath } from './replicate.ts';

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
    expect(res.stdout).toContain('(no existe en HEAD: es un archivo nuevo): archivo nuevo (3 líneas).');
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

    // Un glob parcial no dice cuál es el nombre. Con --no-names el texto va tal cual (aquí, no casa con nadie).
    const partial = await run('--from', HANDLER, '--to', 'lambdas/user-g*/index.ts', '--name', 'parcial', '--no-names');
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

  it('--only-script solo guarda el script, y un script retocado no se pisa sin --replace-script', async () => {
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
    expect(blocked.stderr).toContain(`El script "${SCRIPT}" ya existe y alguien lo ha retocado a mano. No se sobrescribe.`);
    expect(blocked.stderr).toContain('--name <otro-nombre>');
    expect(blocked.stderr).toContain('Para sustituirlo: añade --replace-script.');
    expect(repo.read(SCRIPT)).toContain('servicio-');
    expect(repo.read('lambdas/order-list/index.ts')).not.toContain('service');
    // --force es para los destinos: no sustituye el script.
    expect((await run('--from', HANDLER, '--write', '--force')).code).toBe(1);
    expect(repo.read(SCRIPT)).toContain('servicio-');

    const forced = await run('--from', HANDLER, '--write', '--replace-script');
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

describe('mod replicate: regresiones de la revisión', () => {
  const NOTES = 'lambdas/user-create/NOTES.md';

  it('mod run sobre una réplica solo avisa de --target si se pasó de verdad', async () => {
    edit(HANDLER, addField);
    expect((await run('--from', HANDLER, '--write')).code).toBe(0);
    const plain = await runScript('--script', SCRIPT, '--write');
    expect(plain.code).toBe(0);
    expect(plain.stderr).toBe('');
    expect(plain.stdout).toContain('0 aplicados, 3 ya aplicados, 0 no aplican.');
    const explicit = await runScript('--script', SCRIPT, '--target', 'tests');
    expect(explicit.stderr).toContain('--target se ignora');
  });

  it('--replace-script sustituye el script sin sobrescribir destinos; eso solo lo hace --force', async () => {
    repo.write('lambdas/user-get/NOTES.md', 'notas viejas de user-get\n');
    commitAll(repo.root, 'notas');
    repo.write(NOTES, '# Notas de user-create\n');
    const first = await run('--from', NOTES, '--name', 'notes', '--summary');
    expect(first.stdout).toContain('2 se aplicarían, 0 ya aplicados, 1 no aplica.');
    expect(first.stdout).toContain('1 × el archivo ya existe con otro contenido (con --force se sobrescribe)');

    repo.write('codemods/notes.ts', `${repo.read('codemods/notes.ts')}// retoque\n`);
    const blocked = await run('--from', NOTES, '--name', 'notes', '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('Para sustituirlo: añade --replace-script.');
    expect(blocked.stderr).not.toContain('--force');

    // Seguir la pista regenera el script y NO pisa el archivo que estaba protegido.
    const replaced = await run('--from', NOTES, '--name', 'notes', '--write', '--replace-script');
    expect(replaced.code).toBe(0);
    expect(replaced.stdout).toContain('Script actualizado: codemods/notes.ts');
    expect(replaced.stdout).toContain('2 aplicados, 0 ya aplicados, 1 no aplica.');
    expect(repo.read('codemods/notes.ts')).not.toContain('// retoque');
    expect(repo.read('lambdas/user-get/NOTES.md')).toBe('notas viejas de user-get\n');
    expect(repo.read('lambdas/order-list/NOTES.md')).toBe('# Notas de order-list\n');

    // Sobrescribir el destino es una decisión aparte y explícita.
    const forced = await run('--from', NOTES, '--name', 'notes', '--write', '--force');
    expect(forced.stdout).toContain('1 aplicado, 2 ya aplicados, 0 no aplican.');
    expect(repo.read('lambdas/user-get/NOTES.md')).toBe('# Notas de user-get\n');
  });

  it('un script guardado no se pisa con OTRO cambio aunque nadie lo haya retocado', async () => {
    edit(HANDLER, addField);
    expect((await run('--from', HANDLER, '--name', 'nasty', '--write')).code).toBe(0);
    commitAll(repo.root, 'primer cambio y su script');
    const saved = repo.read('codemods/nasty.ts');
    expect(saved).toMatch(/^\/\/ Cambio: [0-9a-f]{12} /m);

    // Otro cambio distinto sobre el mismo ejemplo, con el mismo --name.
    edit(HANDLER, (text) => text.replace('  return jsonResponse', `  console.info('hola');\n  return jsonResponse`));
    const blocked = await run('--from', HANDLER, '--name', 'nasty', '--summary');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('El script "codemods/nasty.ts" ya existe y guarda OTRO cambio');
    expect(blocked.stderr).toContain('--name <otro-nombre>');
    expect(repo.read('codemods/nasty.ts')).toBe(saved);
    expect(gitIn(repo.root, 'status', '--porcelain')).toBe(` M ${HANDLER}`.trim());

    // La MISMA edición con otras opciones sí regenera su script sin pedir nada.
    const aside = await run('--from', HANDLER, '--name', 'hola', '--summary');
    expect(aside.stdout).toContain('Script guardado: codemods/hola.ts');
    const refined = await run('--from', HANDLER, '--name', 'hola', '--at', 'start', '--summary');
    expect(refined.code).toBe(0);
    expect(refined.stdout).toContain('Script actualizado: codemods/hola.ts');
    expect(repo.read('codemods/hola.ts')).toContain(`at: 'start',`);

    const replaced = await run('--from', HANDLER, '--name', 'nasty', '--summary', '--replace-script');
    expect(replaced.stdout).toContain('Script actualizado: codemods/nasty.ts');
  });

  it('una ruta de --from con otras mayúsculas se resuelve a la real, no se toma por archivo nuevo', async () => {
    edit(HANDLER, addField);
    const res = await run('--from', 'lambdas/User-Create/INDEX.ts', '--summary');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`Aprendido de ${HANDLER} (comparado con HEAD): 1 paso`);
    expect(res.stdout).toContain('Patrón lambdas/*/index.ts: 3 archivos sin contar el ejemplo.');
    expect(repo.read(SCRIPT)).toContain(`example: '${HANDLER}',`);

    const all = ['lambdas/a/index.ts', 'lambdas/A/index.ts', 'lambdas/b/index.ts'];
    expect(resolveExamplePath('lambdas/b/index.ts', all, true)).toBe('lambdas/b/index.ts');
    expect(resolveExamplePath('lambdas/B/Index.ts', all, true)).toBe('lambdas/b/index.ts');
    expect(() => resolveExamplePath('LAMBDAS/a/index.ts', all, true)).toThrow(/varios archivos que solo difieren/);
    expect(() => resolveExamplePath('node_modules/x/index.ts', all, true)).toThrow(/directorio que Boiled ignora/);
    // Con --commit el archivo puede no existir ya en el disco: la ruta se deja como está.
    expect(resolveExamplePath('lambdas/gone/index.ts', all, false)).toBe('lambdas/gone/index.ts');
  });

  it('la pista "Para aplicar" repite el --filter y el --root de la ejecución', async () => {
    edit(HANDLER, addField);
    const cwd = path.join(repo.root, 'lambdas');
    const res = await runCommand(['mod', 'replicate', '--from', HANDLER, '--name', 'r1', '--root', '..', '--filter', 'order-*', '--summary'], { cwd });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('3 archivos sin contar el ejemplo; 1 tras --filter.');
    expect(res.stdout).toContain('Para aplicar: yarn boiled mod run --script codemods/r1.ts --filter "order-*" --root .. --write');

    // Copiada tal cual, aplica solo lo que se acaba de revisar.
    const applied = await runCommand(['mod', 'run', '--script', 'codemods/r1.ts', '--filter', 'order-*', '--root', '..', '--write'], { cwd });
    expect(applied.code).toBe(0);
    expect(applied.stdout).toContain('Resultado en 1 destino: 1 aplicado, 0 ya aplicados, 0 no aplican.');
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`service: 'svc-order-list'`);
    expect(repo.read('lambdas/user-get/index.ts')).not.toContain('service');

    const dry = await runCommand(['mod', 'run', '--script', 'codemods/r1.ts', '--root', '..', '--filter', 'user-*', '--summary'], { cwd });
    expect(dry.stdout).toContain('Para aplicar: yarn boiled mod run --script codemods/r1.ts --filter "user-*" --root .. --write');
    const only = await runCommand(['mod', 'replicate', '--from', HANDLER, '--name', 'r1', '--root', '..', '--only-script'], { cwd });
    expect(only.stdout).toContain('yarn boiled mod run --script codemods/r1.ts --root ..');
  });

  it('con --root, la pista ejecuta el script de ESE monorepo aunque el directorio actual tenga otro con el mismo nombre', async () => {
    // El directorio actual es OTRO monorepo (p. ej. el clon de Boiled) con su propio codemods/r1.ts, que toca todos los handlers.
    const elsewhere = createTempMonorepo({
      lambdas: ['solo-una'],
      files: { 'codemods/r1.ts': `export default ({ sourceFiles }) => {\n  for (const file of sourceFiles) file.insertStatements(0, '// intruso');\n};\n` },
    });
    try {
      // En user-get el ancla no está: es un "no aplica" que nadie debe tocar.
      repo.write('lambdas/user-get/index.ts', repo.read('lambdas/user-get/index.ts').replace('path: event.path });', 'ruta: event.path });'));
      commitAll(repo.root, 'user-get distinto');
      const untouched = repo.read('lambdas/user-get/index.ts');
      edit(HANDLER, addField);
      const cwd = elsewhere.root;
      const root = repo.root;

      const res = await runCommand(['mod', 'replicate', '--from', HANDLER, '--name', 'r1', '--root', root, '--write', '--summary'], { cwd });
      expect(res.code).toBe(0);
      expect(res.stdout).toContain('Resultado en 3 destinos: 2 aplicados, 0 ya aplicados, 1 no aplica.');
      const dry = await runCommand(['mod', 'replicate', '--from', HANDLER, '--name', 'r1', '--root', root, '--filter', 'user-get'], { cwd });
      expect(dry.code).toBe(1);

      // La pista que imprime replicate (mod run --script codemods/r1.ts --root <demo>), tal cual y desde el mismo sitio.
      const again = await runCommand(['mod', 'run', '--script', 'codemods/r1.ts', '--root', root, '--write', '--summary'], { cwd });
      expect(again.code).toBe(0);
      expect(again.stdout).toContain('Resultado en 3 destinos: 0 aplicados, 2 ya aplicados, 1 no aplica.');
      // Hay dos scripts distintos con esa ruta: se dice cuál se ejecuta y cómo pedir el otro.
      expect(again.stderr).toContain('Aviso: "codemods/r1.ts" existe en la raíz del monorepo y en el directorio actual, con contenido distinto.');
      expect(again.stderr).toContain(`Se ejecuta el que está en la raíz del monorepo: ${path.join(root, 'codemods/r1.ts').replaceAll('\\', '/')}`);
      expect(again.stderr).toContain(`Para ejecutar el otro: --script `);
      expect(repo.read('lambdas/user-get/index.ts')).toBe(untouched);
      for (const name of ['order-list', 'user-delete', 'user-get']) expect(repo.read(`lambdas/${name}/index.ts`)).not.toContain('// intruso');

      // Con "./" la ruta es siempre desde el directorio actual: así se pide, a propósito, el otro script.
      const explicit = await runCommand(['mod', 'run', '--script', './codemods/r1.ts', '--root', root, '--filter', 'user-get'], { cwd });
      expect(explicit.stderr).toBe('');
      expect(explicit.stdout).toContain('+// intruso');
      expect(repo.read('lambdas/user-get/index.ts')).toBe(untouched);
    } finally {
      elsewhere.cleanup();
    }
  });

  it('sin --root, si el directorio actual tapa el script con otro de la misma ruta, la pista da la ruta con "../"', async () => {
    edit(HANDLER, addField);
    repo.write('lambdas/codemods/r1.ts', 'export default () => {};\n');
    const cwd = path.join(repo.root, 'lambdas');
    const res = await runCommand(['mod', 'replicate', '--from', HANDLER, '--name', 'r1', '--summary'], { cwd });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('Script guardado: codemods/r1.ts');
    expect(res.stdout).toContain('Para aplicar: yarn boiled mod run --script ../codemods/r1.ts --write');
    const applied = await runCommand(['mod', 'run', '--script', '../codemods/r1.ts', '--write', '--summary'], { cwd });
    expect(applied.code).toBe(0);
    expect(applied.stderr).toBe('');
    expect(applied.stdout).toContain('Resultado en 3 destinos: 3 aplicados, 0 ya aplicados, 0 no aplican.');
  });

  it('un archivo nuevo cuenta todas sus líneas, también las que están en blanco', () => {
    const file = { example: 'lambdas/a/README.md', targets: 'lambdas/{name}/README.md' };
    expect(describeLearned({ ...file, create: ['# a', '', 'Lambda a.', ''] })).toBe('archivo nuevo (3 líneas)');
    expect(describeLearned({ ...file, create: ['# a', ''] })).toBe('archivo nuevo (1 línea)');
    expect(describeLearned({ ...file, create: ['# a', '', 'sin salto final'] })).toBe('archivo nuevo (3 líneas)');
  });

  it('mod run avisa si el ejemplo no tiene aquí el cambio, y --include-example lo trata como destino', async () => {
    const original = repo.read(HANDLER);
    edit(HANDLER, addField);
    expect((await run('--from', HANDLER, '--only-script')).code).toBe(0);

    // Lo normal: el ejemplo tiene el cambio, no hay nada que avisar.
    const normal = await runScript('--script', SCRIPT, '--json');
    expect(normal.stderr).toBe('');
    expect(normal.json<{ examples: unknown }>().examples).toEqual([{ file: HANDLER, status: 'done' }]);

    // Otra rama u otro monorepo: el archivo de ejemplo está, pero sin el cambio.
    repo.write(HANDLER, original);
    const other = await runScript('--script', SCRIPT, '--summary');
    expect(other.code).toBe(0);
    expect(other.stdout).toContain('Patrón lambdas/*/index.ts: 3 archivos sin contar el ejemplo.');
    expect(other.stderr).toContain(`Aviso: el archivo de ejemplo (${HANDLER}) no es destino y no se toca, pero aquí no tiene el cambio que describe el script`);
    expect(other.stderr).toContain(`yarn boiled mod run --script ${SCRIPT} --include-example`);
    expect((await runScript('--script', SCRIPT, '--json')).json<{ examples: unknown }>().examples).toEqual([{ file: HANDLER, status: 'apply' }]);
    // Fuera del --filter no se menciona.
    expect((await runScript('--script', SCRIPT, '--filter', 'order-*')).stderr).toBe('');

    const included = await runScript('--script', SCRIPT, '--include-example', '--write', '--summary');
    expect(included.stderr).toBe('');
    expect(included.stdout).toContain('Patrón lambdas/*/index.ts: 4 archivos, con el ejemplo incluido (--include-example).');
    expect(included.stdout).toContain('Resultado en 4 destinos: 4 aplicados, 0 ya aplicados, 0 no aplican.');
    expect(repo.read(HANDLER)).toContain(`service: 'svc-user-create'`);
  });

  it('una ejecución que falla por los destinos no deja ningún script, y --to no puede salir de la raíz', async () => {
    edit(HANDLER, addField);
    for (const glob of ['../outside/*.ts', 'C:/Windows/*.ini', '/etc/*.conf', 'lambdas/*/../../../outside/x.ts']) {
      const res = await run('--from', HANDLER, '--to', glob, '--name', 't1');
      expect(res.code, glob).toBe(2);
      expect(res.stderr).toContain(`--to "${glob}" no vale: `);
      // Tampoco con --only-script se guarda un patrón que sale del monorepo.
      expect((await run('--from', HANDLER, '--to', glob, '--name', 't1', '--only-script')).code).toBe(2);
    }
    const nothing = await run('--from', HANDLER, '--to', 'nada/*/x.ts', '--name', 't1');
    expect(nothing.code).toBe(1);
    expect(nothing.stderr).toContain('El patrón "nada/*/x.ts" no casa con ningún archivo aparte del ejemplo');
    expect(nothing.stdout).not.toContain('Script guardado');
    expect((await run('--from', HANDLER, '--to', 'nada/*/x.ts', '--name', 't1', '--json')).code).toBe(1);
    expect((await run('--from', HANDLER, '--name', 't1', '--filter', 'no-existe-*')).stderr).toContain('Ningún destino pasa el filtro.');
    expect(repo.exists('codemods')).toBe(false);

    // Archivo nuevo con un --to que se sale: lo mismo.
    repo.write(NOTES, '# Notas\n');
    expect((await run('--from', NOTES, '--to', '../outside/created.md', '--name', 't3')).code).toBe(2);
    expect(repo.exists('codemods')).toBe(false);

    // Una ejecución fallida tampoco pisa un script bueno que ya existía.
    expect((await run('--from', HANDLER, '--name', 't1')).code).toBe(0);
    const good = repo.read('codemods/t1.ts');
    expect((await run('--from', HANDLER, '--to', 'nada/*/x.ts', '--name', 't1')).code).toBe(1);
    expect(repo.read('codemods/t1.ts')).toBe(good);

    // Y un script retocado a mano con un patrón que se sale se rechaza al cargarlo.
    repo.write('codemods/t1.ts', good.replace(`targets: 'lambdas/{name}/index.ts'`, `targets: '../otro/{name}/index.ts'`));
    const bad = await runScript('--script', 'codemods/t1.ts');
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('no es válida: files[0].targets ("../otro/{name}/index.ts") sale de la raíz del monorepo con ".."');

    expect(unsafeTargetsReason('lambdas/{name}/index.ts')).toBeUndefined();
    expect(unsafeTargetsReason('./lambdas/**/x.ts')).toBeUndefined();
    expect(unsafeTargetsReason('..\\fuera\\*.ts')).toContain('".."');
    expect(unsafeTargetsReason('D:\\x\\*.ts')).toContain('ruta absoluta');
    expect(unsafeTargetsReason('  ')).toBe('está vacío');
  });

  it('un --to que no dice el nombre no copia el nombre del ejemplo en otros archivos: se niega y propone --filter', async () => {
    // Una línea nueva con el nombre del ejemplo dentro.
    edit(HANDLER, (text) => text.replace('  return jsonResponse(', `  console.info('user-create: inicio', event.path);\n  return jsonResponse(`));
    const before = repo.read('lambdas/user-get/index.ts');

    for (const glob of ['lambdas/user-g*/index.ts', 'lambdas/order-{name}/index.ts']) {
      const res = await run('--from', HANDLER, '--to', glob, '--name', 'n1', '--write');
      expect(res.code, glob).toBe(1);
      expect(res.stderr).toContain(`--to "${glob}" no dice cómo se llama cada destino, y el cambio lleva el nombre del ejemplo ("user-create", 1 vez)`);
      expect(res.stderr).toContain(`quita --to (el patrón deducido es lambdas/*/index.ts) y acota con --filter "${glob.split('/')[1]?.replace('{name}', '*')}"`);
      expect(res.stderr).toContain('añade --no-names');
      // El aviso no manda marcar con {name} lo que ya lo lleva.
      expect(res.stderr.includes('marca con {name}')).toBe(!glob.includes('{name}'));
      expect(res.stdout).toBe('');
    }
    expect(repo.exists('codemods')).toBe(false);
    expect(repo.read('lambdas/user-get/index.ts')).toBe(before);

    // Lo que propone la pista funciona y adapta el nombre.
    const filtered = await run('--from', HANDLER, '--name', 'n1', '--filter', 'user-g*', '--write');
    expect(filtered.code).toBe(0);
    expect(filtered.stderr).not.toContain('--to');
    expect(repo.read('lambdas/user-get/index.ts')).toContain(`console.info('user-get: inicio', event.path);`);
    expect(repo.read('lambdas/order-list/index.ts')).not.toContain('inicio');

    // Con --no-names se copia tal cual, a sabiendas.
    const literal = await run('--from', HANDLER, '--to', 'lambdas/order-*/index.ts', '--name', 'n2', '--no-names', '--write');
    expect(literal.code).toBe(0);
    expect(repo.read('lambdas/order-list/index.ts')).toContain(`console.info('user-create: inicio', event.path);`);
  });

  it('un --to parcial vale sin más si el cambio no lleva el nombre del ejemplo, y {name} parcial se deduce de la ruta del ejemplo', async () => {
    edit(HANDLER, (text) => text.replace('  return jsonResponse(', `  console.info('inicio', event.path);\n  return jsonResponse(`));
    const plain = await run('--from', HANDLER, '--to', 'lambdas/user-g*/index.ts', '--name', 'p1', '--write');
    expect(plain.code).toBe(0);
    expect(plain.stderr).not.toContain('--to');
    expect(plain.stdout).toContain('Resultado en 1 destino: 1 aplicado, 0 ya aplicados, 0 no aplican.');
    expect(repo.read('lambdas/user-get/index.ts')).toContain(`console.info('inicio', event.path);`);

    // "user-{name}": en el ejemplo (user-create) el nombre es "create"; en user-delete, "delete".
    edit(HANDLER, (text) => text.replace(`'inicio'`, `'inicio de create'`));
    const slot = await run('--from', HANDLER, '--to', 'lambdas/user-{name}/index.ts', '--name', 'p2', '--filter', 'user-delete', '--write');
    expect(slot.code).toBe(0);
    expect(slot.stdout).toContain('Nombre del ejemplo: "create"');
    expect(repo.read('lambdas/user-delete/index.ts')).toContain(`console.info('inicio de delete', event.path);`);
  });

  it('--from con una carpeta es un error de uso con pista, no un error interno', async () => {
    edit(HANDLER, addField);
    for (const cwd of [repo.root, path.join(repo.root, 'lambdas')]) {
      const value = cwd === repo.root ? 'lambdas/user-create' : 'user-create';
      const res = await runCommand(['mod', 'replicate', '--from', value], { cwd });
      expect(res.code).toBe(2);
      expect(res.stderr).toBe(
        `Error: --from debe ser un archivo, no una carpeta: "${value}".\nPista: Pasa el archivo que editaste a mano, p. ej. --from lambdas/user-create/index.ts\n`,
      );
    }
    expect(repo.exists('codemods')).toBe(false);
  });

  it('rechaza saltos de línea en --from, --to, --base y --commit, y la cabecera del script nunca se sale de sus comentarios', async () => {
    edit(HANDLER, addField);
    const evil = 'lambdas/*/index.ts\nconsole.log("INYECTADO");//';
    for (const args of [['--to', evil], ['--to', 'lambdas/*/index.ts\u2028x'], ['--from', `${HANDLER}\r\n`], ['--base', 'HEAD\nx'], ['--commit', 'HEAD\tx']]) {
      const res = await run('--from', HANDLER, ...args, '--name', 'inj', '--only-script');
      expect(res.code, JSON.stringify(args)).toBe(2);
      expect(res.stderr).toContain(`${args[0]} lleva un salto de línea u otro carácter de control`);
    }
    expect(repo.exists('codemods')).toBe(false);
    expect(unsafeTargetsReason(evil)).toContain('carácter de control');

    // Un script retocado a mano con un salto de línea en "targets" se rechaza al cargarlo.
    expect((await run('--from', HANDLER, '--name', 'inj', '--only-script')).code).toBe(0);
    repo.write('codemods/inj.ts', repo.read('codemods/inj.ts').replace(`targets: 'lambdas/{name}/index.ts'`, `targets: 'lambdas/{name}/index.ts\\nx'`));
    const bad = await runScript('--script', 'codemods/inj.ts');
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('carácter de control');
  });

  it('si no aplica en ningún destino no dice "todo estaba ya al día", y sale con 1', async () => {
    repo.write(NOTES, '# Notas\n');
    repo.write('lambdas/user-get/NOTES.md', 'otras notas\n');
    const none = await run('--from', NOTES, '--filter', 'user-get', '--summary');
    expect(none.code).toBe(1);
    expect(none.stdout).not.toContain('al día');
    expect(none.stdout).toContain('Sin cambios: ningún destino recibiría el cambio.');
    expect(none.stdout).toContain('Resultado en 1 destino: 0 se aplicarían, 0 ya aplicados, 1 no aplica.');
    expect(none.stderr).toContain('El cambio no aplica en ningún destino: no se tocó nada.');
    expect((await run('--from', NOTES, '--filter', 'user-get', '--write')).stdout).toContain('Sin cambios: ningún destino recibió el cambio.');

    // Unos ya lo tienen y otro no aplica: código 0, y tampoco "todo al día".
    expect((await run('--from', NOTES, '--write')).code).toBe(0);
    const mixed = await run('--from', NOTES, '--write');
    expect(mixed.code).toBe(0);
    expect(mixed.stdout).toContain('Sin cambios: los destinos que aplican ya tenían el cambio; el resto no aplica.');
    expect(mixed.stdout).toContain('0 aplicados, 2 ya aplicados, 1 no aplica.');
    // Sin ningún "no aplica", la frase de siempre.
    expect((await run('--from', NOTES, '--write', '--filter', '!user-get')).stdout).toContain('Sin cambios: todo estaba ya al día.');
  });

  it('la lista de "no aplican" avisa cuando se corta, y --list-skipped la da entera', async () => {
    repo.cleanup();
    const names = Array.from({ length: 11 }, (_, index) => `item-${String(index).padStart(2, '0')}`);
    setup({ lambdas: ['user-create', 'user-get', ...names] });
    // Las once "item-*" escriben el return de otra forma: el ancla no está.
    for (const name of names) edit(`lambdas/${name}/index.ts`, (text) => text.replace('path: event.path });', 'ruta: event.path });'));
    edit(HANDLER, addField);

    const cut = await run('--from', HANDLER, '--summary');
    expect(cut.code).toBe(0);
    expect(cut.stdout).toContain('Resultado en 12 destinos: 1 se aplicaría, 0 ya aplicados, 11 no aplican.');
    expect(cut.stdout).toContain('lambdas/item-07/index.ts… y 3 más\n  Lista cortada a 8 archivos por motivo. Para verla entera, uno por línea: repite con --list-skipped.\n');
    expect(cut.stdout).not.toContain('lambdas/item-10/index.ts');

    for (const full of [await run('--from', HANDLER, '--summary', '--list-skipped'), await runScript('--script', SCRIPT, '--list-skipped')]) {
      expect(full.code).toBe(0);
      expect(full.stdout).not.toContain('Lista cortada');
      expect(full.stdout).not.toContain('más\n');
      for (const name of names) expect(full.stdout).toContain(`\n      lambdas/${name}/index.ts\n`);
    }
    // Con ocho o menos no hay nada cortado ni nada que avisar.
    expect((await run('--from', HANDLER, '--filter', 'item-00', '--filter', 'item-01', '--filter', 'user-get')).stdout).not.toContain('Lista cortada');
    // --list-skipped es de las réplicas: con un codemod se avisa.
    repo.write('codemods/nada.ts', 'export default () => {};\n');
    expect((await runScript('--script', 'codemods/nada.ts', '--list-skipped')).stderr).toContain('--list-skipped solo vale para réplicas');
  });

  it('la cabecera del script dice desde dónde valen sus comandos', async () => {
    edit(HANDLER, addField);
    expect((await run('--from', HANDLER, '--only-script')).code).toBe(0);
    expect(repo.read(SCRIPT)).toContain(
      `// Aplicar: yarn boiled mod run --script ${SCRIPT} --write\n// (desde la raíz del monorepo; desde otra carpeta, añade --root <ruta-del-monorepo>. Para acotar: --filter "<glob>")\n`,
    );
  });

  it('cortar la salida con una tubería (| head) no revienta, y con --write se escribe igual', async () => {
    edit(HANDLER, addField);
    const boiledRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
    const child = spawn(
      process.execPath,
      [path.join(boiledRoot, 'node_modules/tsx/dist/cli.mjs'), path.join(boiledRoot, 'packages/boiled/src/cli.ts'), 'mod', 'replicate', '--from', HANDLER, '--write'],
      { cwd: repo.root, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    // Como "head -1": lee la primera línea y cierra la tubería.
    child.stdout.once('data', () => child.stdout.destroy());
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    expect(stderr).toBe('');
    expect(code).toBe(0);
    for (const name of OTHERS) expect(repo.read(`lambdas/${name}/index.ts`)).toContain(`service: 'svc-${name}'`);
  }, 30_000);
});
