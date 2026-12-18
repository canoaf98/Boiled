// `boiled list`: el inventario del monorepo. Su uso estrella es detectar
// lambdas sin pruebas: `boiled list lambdas` las marca una a una.
import { readFileSync } from 'node:fs';
import {
  CLI,
  type CommandContext,
  type ComponentInfo,
  defineCommand,
  discoverComponents,
  discoverLambdas,
  discoverPackages,
  discoverWebs,
  formatTable,
  plural,
  type Workspace,
} from '../core/index.ts';

/** Una lambda con el recuento de sus pruebas. */
export interface LambdaRow {
  name: string;
  packageName: string | undefined;
  dir: string;
  handler: string;
  test: string;
  /** ¿Existe el archivo de pruebas? */
  hasTest: boolean;
  /** Cuántos `it(...)` / `test(...)` contiene (0 si no hay archivo). */
  tests: number;
}

export interface WebRow {
  name: string;
  packageName: string | undefined;
  dir: string;
  components: number;
}

export interface PackageRow {
  name: string;
  packageName: string | undefined;
  dir: string;
}

export interface ComponentRow {
  name: string;
  web: string;
  file: string;
  testFile: string | undefined;
}

const TEST_FUNCTIONS = new Set(['it', 'test']);

/**
 * Cuenta las pruebas de un archivo: llamadas a `it(...)` o `test(...)`,
 * incluidas sus variantes (`it.skip`, `it.only`, `test.each([...])(...)`).
 * Usa el AST, así que no cuenta las que están comentadas. Entiende los alias
 * (`import { it as caso } from 'vitest'`) y el espacio de nombres
 * (`import * as v from 'vitest'` → `v.it(...)`).
 */
export async function countTests(texts: readonly string[]): Promise<number[]> {
  // Atajo: un archivo sin "it(" ni "test" no necesita parsearse.
  if (!texts.some((text) => /\b(?:it|test)\b/.test(text))) return texts.map(() => 0);

  // ts-morph es pesado: solo se carga si de verdad hay pruebas que contar.
  const { createTsProject, tsMorph } = await import('../core/project.ts');
  const { Node, SyntaxKind } = tsMorph;
  const project = createTsProject();

  /**
   * `it`, `it.skip`, `it.each([...])` → el identificador de la izquierda del todo.
   * Si ese identificador es un espacio de nombres (`v.it.skip`), cuenta el siguiente (`it`).
   */
  const rootName = (node: import('ts-morph').Node, namespaces: ReadonlySet<string>): string | undefined => {
    let current = node;
    let firstProperty: string | undefined;
    for (;;) {
      if (Node.isIdentifier(current)) {
        const name = current.getText();
        return namespaces.has(name) ? firstProperty : name;
      }
      if (Node.isPropertyAccessExpression(current)) {
        firstProperty = current.getName();
        current = current.getExpression();
      } else if (Node.isCallExpression(current)) {
        current = current.getExpression();
      } else if (Node.isTaggedTemplateExpression(current)) {
        current = current.getTag();
      } else {
        return undefined;
      }
    }
  };

  return texts.map((text, index) => {
    if (!/\b(?:it|test)\b/.test(text)) return 0;
    const file = project.createSourceFile(`__count_${index}.test.tsx`, text, { overwrite: true });
    // Nombres con los que este archivo llama a it/test: los normales más los alias de sus imports.
    const names = new Set(TEST_FUNCTIONS);
    const namespaces = new Set<string>();
    for (const declaration of file.getImportDeclarations()) {
      for (const item of declaration.getNamedImports()) {
        const alias = item.getAliasNode()?.getText();
        if (alias !== undefined && TEST_FUNCTIONS.has(item.getName())) names.add(alias);
      }
      const namespace = declaration.getNamespaceImport()?.getText();
      if (namespace !== undefined) namespaces.add(namespace);
    }
    let count = 0;
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const name = rootName(call.getExpression(), namespaces);
      if (name === undefined || !names.has(name)) continue;
      // En `it.each([...])('nombre', fn)` hay dos llamadas: solo cuenta la de fuera.
      const parent = call.getParent();
      if (parent !== undefined && Node.isCallExpression(parent) && parent.getExpression() === call) continue;
      count += 1;
    }
    project.removeSourceFile(file);
    return count;
  });
}

async function lambdaRows(ws: Workspace, filter: readonly string[]): Promise<LambdaRow[]> {
  const lambdas = discoverLambdas(ws, { filter });
  const texts = lambdas.map((lambda) => (lambda.hasTest ? readFileSync(ws.abs(lambda.testPath), 'utf8') : ''));
  const counts = await countTests(texts);
  return lambdas.map((lambda, index) => ({
    name: lambda.name,
    packageName: lambda.packageName,
    dir: lambda.relDir,
    handler: lambda.handlerPath,
    test: lambda.testPath,
    hasTest: lambda.hasTest,
    tests: counts[index] ?? 0,
  }));
}

function componentRows(ws: Workspace, filter: readonly string[]): ComponentRow[] {
  return discoverComponents(ws, { filter }).map((component: ComponentInfo) => ({
    name: component.name,
    web: component.web,
    file: component.file,
    testFile: component.testFile,
  }));
}

function webRows(ws: Workspace, filter: readonly string[]): WebRow[] {
  const all = discoverComponents(ws);
  return discoverWebs(ws, { filter }).map((web) => ({
    name: web.name,
    packageName: web.packageName,
    dir: web.relDir,
    components: all.filter((component) => component.web === web.name).length,
  }));
}

function packageRows(ws: Workspace, filter: readonly string[]): PackageRow[] {
  return discoverPackages(ws, { filter }).map((pkg) => ({
    name: pkg.name,
    packageName: pkg.packageName,
    dir: pkg.relDir,
  }));
}

/** Una lambda está "sin pruebas" si no tiene archivo o el archivo no tiene ningún `it`. */
function isUntested(lambda: LambdaRow): boolean {
  return !lambda.hasTest || lambda.tests === 0;
}

function testsCell(ws: Workspace, lambda: LambdaRow, testFile: string): string {
  if (!lambda.hasTest) return `sin pruebas (falta ${testFile})`;
  if (lambda.tests > 0) return plural(lambda.tests, 'prueba');
  // "Vacío" solo si de verdad no tiene nada; con contenido, lo que falta es un it/test.
  if (readFileSync(ws.abs(lambda.test), 'utf8').trim() === '') return `sin pruebas (${testFile} vacío)`;
  return `sin pruebas (${testFile} sin ningún it/test)`;
}

function lambdasFooter(lambdas: readonly LambdaRow[]): string {
  const untested = lambdas.filter(isUntested).length;
  const total = lambdas.reduce((sum, lambda) => sum + lambda.tests, 0);
  const tail = untested === 0 ? 'todas con pruebas' : `${untested} sin pruebas`;
  return `${plural(lambdas.length, 'lambda')}, ${plural(total, 'prueba')}, ${tail}.`;
}

function printLambdas(ctx: CommandContext, lambdas: readonly LambdaRow[]): void {
  const ws = ctx.workspace();
  const { testFile } = ws.config;
  if (lambdas.length > 0) {
    ctx.out.print(
      formatTable(
        lambdas.map((lambda) => [lambda.name, lambda.dir, testsCell(ws, lambda, testFile)]),
        ['LAMBDA', 'RUTA', 'PRUEBAS'],
      ),
    );
    ctx.out.print();
  }
  ctx.out.print(lambdasFooter(lambdas));
}

function printWebs(ctx: CommandContext, webs: readonly WebRow[]): void {
  if (webs.length > 0) {
    ctx.out.print(
      formatTable(
        webs.map((web) => [web.name, web.packageName ?? '-', web.dir, String(web.components)]),
        ['WEB', 'PAQUETE', 'RUTA', 'COMPONENTES'],
      ),
    );
    ctx.out.print();
  }
  ctx.out.print(`${plural(webs.length, 'web')}.`);
}

function printComponents(ctx: CommandContext, components: readonly ComponentRow[]): void {
  if (components.length > 0) {
    ctx.out.print(
      formatTable(
        components.map((component) => [
          component.name,
          component.web,
          component.file,
          component.testFile === undefined ? 'sin prueba' : 'con prueba',
        ]),
        ['COMPONENTE', 'WEB', 'ARCHIVO', 'PRUEBA'],
      ),
    );
    ctx.out.print();
  }
  const untested = components.filter((component) => component.testFile === undefined).length;
  const tail = untested === 0 ? '' : `, ${untested} sin prueba`;
  ctx.out.print(`${plural(components.length, 'componente')}${tail}.`);
}

function printPackages(ctx: CommandContext, packages: readonly PackageRow[]): void {
  if (packages.length > 0) {
    ctx.out.print(
      formatTable(
        packages.map((pkg) => [pkg.name, pkg.packageName ?? '-', pkg.dir]),
        ['PAQUETE', 'NOMBRE NPM', 'RUTA'],
      ),
    );
    ctx.out.print();
  }
  ctx.out.print(`${plural(packages.length, 'paquete')}.`);
}

export const commands = [
  defineCommand({
    name: 'list',
    summary: 'Lista lambdas, webs, componentes o paquetes.',
    usage: 'list [lambdas|webs|components|packages]',
    description:
      'Sin argumento muestra un resumen de todo. "list lambdas" indica cuántas pruebas (it/test) tiene cada una ' +
      'y marca las que no tienen ninguna. Respeta --filter y --json.',
    positionals: [
      { name: 'qué', description: 'Qué listar. Si falta, se lista todo.', required: false, choices: ['lambdas', 'webs', 'components', 'packages'] },
    ],
    examples: [
      'list',
      `list lambdas --filter "user-*"`,
      'list components --json',
    ],
    writes: false,
    async run(ctx) {
      const what = ctx.args.optionalPositional(0);
      const ws = ctx.workspace();
      const filter = ctx.common.filter;

      if (what === 'lambdas') {
        const lambdas = await lambdaRows(ws, filter);
        ctx.out.data(lambdas);
        printLambdas(ctx, lambdas);
        return;
      }
      if (what === 'webs') {
        const webs = webRows(ws, filter);
        ctx.out.data(webs);
        printWebs(ctx, webs);
        return;
      }
      if (what === 'components') {
        const components = componentRows(ws, filter);
        ctx.out.data(components);
        printComponents(ctx, components);
        return;
      }
      if (what === 'packages') {
        const packages = packageRows(ws, filter);
        ctx.out.data(packages);
        printPackages(ctx, packages);
        return;
      }

      // Sin argumento: un resumen corto (con 200 lambdas, la tabla entera no cabe en pantalla).
      const lambdas = await lambdaRows(ws, filter);
      const webs = webRows(ws, filter);
      const components = componentRows(ws, filter);
      const packages = packageRows(ws, filter);
      ctx.out.data({ lambdas, webs, components, packages });

      const untested = lambdas.filter(isUntested);
      const tests = lambdas.reduce((sum, lambda) => sum + lambda.tests, 0);
      ctx.out.print(
        formatTable([
          ['Lambdas', String(lambdas.length), `${plural(tests, 'prueba')}, ${untested.length} sin pruebas`],
          ['Webs', String(webs.length), webs.map((web) => web.name).join(', ')],
          ['Componentes', String(components.length), ''],
          ['Paquetes', String(packages.length), packages.map((pkg) => pkg.name).join(', ')],
        ]),
      );
      if (untested.length > 0) {
        ctx.out.print();
        ctx.out.print('Lambdas sin pruebas:');
        for (const lambda of untested) ctx.out.print(`  ${lambda.dir}`);
      }
      ctx.out.print();
      ctx.out.print(`Detalle: ${CLI} list lambdas | webs | components | packages`);
    },
  }),
];
