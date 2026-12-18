// Añade una prueba (un `it`) al archivo de pruebas de cada lambda.
import path from 'node:path';
import type { CallExpression, Node, SourceFile } from 'ts-morph';
import {
  defineCommand,
  discoverLambdas,
  plural,
  readTextIfExists,
  resolveTargets,
  toLf,
  toPosix,
  UsageError,
  UserError,
} from '../../core/index.ts';
import { ensureNamedImport } from '../../core/imports.ts';
import { createTsProject, openTsProject, tsMorph } from '../../core/project.ts';

const { SyntaxKind } = tsMorph;

export interface AddTestSpec {
  /** Título de la prueba. */
  name: string;
  /** Código del cuerpo. Sin cuerpo se añade un `it.todo`. */
  body?: string | undefined;
  /** Título del describe donde va la prueba. Sin él, el primero del archivo. */
  describe?: string | undefined;
  /** Título del describe que se crea si el archivo no tiene ninguno. */
  fallbackDescribe: string;
}

/** Las funciones de vitest que organizan un archivo de pruebas. */
type VitestFn = 'describe' | 'it' | 'test';

function isVitestFn(name: string | undefined): name is VitestFn {
  return name === 'describe' || name === 'it' || name === 'test';
}

/** Cómo llama ESTE archivo a las funciones de vitest. */
interface VitestNames {
  /** Nombre original → nombre local: `import { it as spec }` da `it → spec`. */
  locals: Map<string, string>;
  /** `vt` en `import * as vt from 'vitest'`. */
  namespace: string | undefined;
}

/** Los `import … from 'vitest'` que traen valores (los `import type` no sirven para llamar a nada). */
function vitestImports(file: SourceFile): tsMorph.ImportDeclaration[] {
  return file.getImportDeclarations().filter((item) => item.getModuleSpecifierValue() === 'vitest' && !item.isTypeOnly());
}

function vitestNames(file: SourceFile): VitestNames {
  const names: VitestNames = { locals: new Map(), namespace: undefined };
  for (const declaration of vitestImports(file)) {
    names.namespace ??= declaration.getNamespaceImport()?.getText();
    for (const item of declaration.getNamedImports()) {
      if (item.isTypeOnly()) continue;
      const local = item.getAliasNode()?.getText() ?? item.getName();
      // Si un nombre está con y sin alias, manda el que no lleva alias.
      if (!names.locals.has(item.getName()) || local === item.getName()) names.locals.set(item.getName(), local);
    }
  }
  return names;
}

/** Una llamada a describe/it/test ya interpretada. */
interface VitestCall {
  call: CallExpression;
  fn: VitestFn;
  /** Lo que cuelga del nombre: `['skip']` en `describe.skip(...)`. */
  modifiers: string[];
  /** `describe.each(casos)(...)`: la función sale de otra llamada. */
  curried: boolean;
}

/**
 * Interpreta `it(...)`, `spec(...)` (alias), `vt.it(...)` (namespace),
 * `describe.skip(...)`, `test.each(...)(...)`… Devuelve `undefined` si la
 * llamada no es de describe/it/test.
 */
function vitestCall(call: CallExpression, names: VitestNames): VitestCall | undefined {
  const chain: string[] = [];
  let curried = false;
  let expression: Node = call.getExpression();
  for (;;) {
    if (expression.isKind(SyntaxKind.PropertyAccessExpression)) {
      chain.unshift(expression.getName());
      expression = expression.getExpression();
    } else if (expression.isKind(SyntaxKind.CallExpression)) {
      curried = true;
      expression = expression.getExpression();
    } else {
      break;
    }
  }
  if (!expression.isKind(SyntaxKind.Identifier)) return undefined;
  const root = expression.getText();
  let fn: string | undefined;
  if (root === names.namespace) {
    fn = chain.shift();
  } else {
    // Alias (`spec` → `it`) o, si no es un nombre importado, el propio nombre (globales de vitest).
    fn = [...names.locals].find(([, local]) => local === root)?.[0] ?? root;
  }
  return isVitestFn(fn) ? { call, fn, modifiers: chain, curried } : undefined;
}

function vitestCalls(scope: Node, names: VitestNames, wanted: readonly VitestFn[]): VitestCall[] {
  return scope.getDescendantsOfKind(SyntaxKind.CallExpression).flatMap((call) => {
    const found = vitestCall(call, names);
    return found !== undefined && wanted.includes(found.fn) ? [found] : [];
  });
}

/** Variantes de describe que se ejecutan una vez y siempre: ahí sí se puede añadir una prueba. */
const PLAIN_MODIFIERS: readonly string[] = ['only', 'concurrent', 'sequential', 'shuffle'];

/**
 * ¿Sirve como describe principal? No valen `describe.skip`/`todo`/`skipIf`/`runIf`
 * (la prueba nueva no se ejecutaría) ni `describe.each`/`for` (se ejecutaría una vez por caso).
 */
function isPlainDescribe(found: VitestCall): boolean {
  return !found.curried && found.modifiers.every((modifier) => PLAIN_MODIFIERS.includes(modifier));
}

/** Título de un describe/it: su primer argumento, si es un texto fijo. */
function titleOf(call: CallExpression): string | undefined {
  const first = call.getArguments()[0];
  if (first === undefined) return undefined;
  if (first.isKind(SyntaxKind.StringLiteral) || first.isKind(SyntaxKind.NoSubstitutionTemplateLiteral)) {
    return first.getLiteralText();
  }
  return undefined;
}

/** El bloque `{ ... }` de la función que recibe un describe, si lo tiene. */
function bodyBlockOf(call: CallExpression): Node | undefined {
  const callback = call.getArguments().at(-1);
  if (callback === undefined) return undefined;
  if (!callback.isKind(SyntaxKind.ArrowFunction) && !callback.isKind(SyntaxKind.FunctionExpression)) return undefined;
  const body = callback.getBody();
  return body.isKind(SyntaxKind.Block) ? body : undefined;
}

/** Sangría (espacios o tabuladores) de la línea en la que está `position`. */
function indentAt(text: string, position: number): string {
  const lineStart = text.lastIndexOf('\n', position - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? '';
}

/** Un nivel de sangría del archivo: tabulador si los usa; si no, lo que mida su primera sangría. */
function indentUnit(text: string): string {
  const first = /^([ \t]+)\S/m.exec(text)?.[1];
  if (first === undefined) return '  ';
  return first.startsWith('\t') ? '\t' : first;
}

/** Una línea de código que se va a insertar. */
export interface CodeLine {
  text: string;
  /**
   * La línea empieza DENTRO de un template literal (`…`) de varias líneas:
   * sus espacios iniciales son parte de la cadena, así que no se sangra.
   */
  fixed: boolean;
}

/** Por cada línea de `source` (con LF): ¿empieza dentro de un template literal? */
function linesInsideTemplates(source: string): boolean[] {
  const lines = source.split('\n');
  const inside = lines.map(() => false);
  if (!source.includes('`')) return inside;

  const prefix = 'async () => {\n';
  const scratch = createTsProject().createSourceFile('cuerpo.ts', `${prefix}${source}\n};\n`);
  const templates = [
    ...scratch.getDescendantsOfKind(SyntaxKind.NoSubstitutionTemplateLiteral),
    ...scratch.getDescendantsOfKind(SyntaxKind.TemplateExpression),
  ].map((node) => ({ start: node.getStart() - prefix.length, end: node.getEnd() - prefix.length }));

  let lineBreak = -1;
  for (let index = 1; index < lines.length; index += 1) {
    // Posición del salto de línea que precede a esta línea.
    lineBreak += (lines[index - 1] ?? '').length + 1;
    const position = lineBreak;
    inside[index] = templates.some((range) => range.start < position && position < range.end - 1);
  }
  return inside;
}

let lastBody: { code: string; lines: CodeLine[] } | undefined;

/**
 * Prepara el cuerpo de una prueba: quita líneas vacías de los extremos,
 * espacios finales y la sangría común. Las líneas que continúan un template
 * literal se dejan EXACTAMENTE como están (tocarlas cambiaría la cadena).
 */
export function bodyLines(code: string): CodeLine[] {
  // El mismo cuerpo se reparte por cientos de archivos: se prepara una sola vez.
  if (lastBody?.code === code) return lastBody.lines;

  const source = toLf(code);
  const inside = linesInsideTemplates(source);
  const lines: CodeLine[] = source.split('\n').map((text, index) => ({
    // Si la línea siguiente sigue dentro del template, los espacios finales de esta son de la cadena.
    text: inside[index + 1] === true ? text : text.trimEnd(),
    fixed: inside[index] === true,
  }));
  while (lines[0]?.text === '' && lines[1]?.fixed !== true) lines.shift();
  while (lines.length > 0 && lines.at(-1)?.text === '' && lines.at(-1)?.fixed !== true) lines.pop();

  const indents = lines
    .filter((line) => !line.fixed && line.text !== '')
    .map((line) => /^[ \t]*/.exec(line.text)?.[0].length ?? 0);
  const common = indents.length === 0 ? 0 : Math.min(...indents);
  const result = lines.map((line) => (line.fixed ? line : { text: line.text.slice(common), fixed: false }));
  lastBody = { code, lines: result };
  return result;
}

/** Quita líneas vacías de los extremos y la sangría común. */
export function dedent(code: string): string[] {
  return bodyLines(code).map((line) => line.text);
}

function quote(text: string, double: boolean): string {
  const mark = double ? '"' : "'";
  return mark + text.replaceAll('\\', '\\\\').replaceAll(mark, `\\${mark}`) + mark;
}

/** Sangra cada línea, salvo las vacías y las que continúan un template literal. */
function indent(lines: readonly CodeLine[], prefix: string): CodeLine[] {
  return lines.map((line) => (line.fixed || line.text === '' ? line : { text: prefix + line.text, fixed: false }));
}

const code = (...texts: string[]): CodeLine[] => texts.map((text) => ({ text, fixed: false }));

const join = (lines: readonly CodeLine[]): string => lines.map((line) => line.text).join('\n');

/**
 * Garantiza que `names` se puedan usar tal cual (sin alias) en el archivo,
 * añadiéndolos al `import { ... } from 'vitest'` en orden alfabético si lo había.
 */
function ensureVitestImports(file: SourceFile, names: readonly string[], usesGlobals: boolean): void {
  const wanted = [...new Set(names)];
  if (wanted.length === 0) return;
  const declarations = vitestImports(file);
  if (declarations.length === 0) {
    // Sin import y con describe/it ya en uso: el proyecto usa los globales de vitest.
    if (usesGlobals) return;
    file.insertImportDeclaration(0, { moduleSpecifier: 'vitest', namedImports: wanted.sort() });
    return;
  }
  const hasPlain = (name: string): boolean =>
    vitestImports(file).some((declaration) =>
      declaration.getNamedImports().some((item) => item.getName() === name && item.getAliasNode() === undefined && !item.isTypeOnly()),
    );
  const withBraces = declarations.find(
    (item) => item.getNamespaceImport() === undefined && item.getImportClause() !== undefined,
  );
  for (const name of wanted) {
    if (hasPlain(name)) continue;
    if (withBraces === undefined) {
      // Solo hay `import * as vt from 'vitest'`: los nombres sueltos van en un import aparte.
      ensureNamedImport(file, 'vitest', { name, alias: undefined });
      continue;
    }
    const existing = withBraces.getNamedImports().map((item) => item.getName());
    const sorted = existing.every((item, index) => index === 0 || (existing[index - 1] ?? '') <= item);
    const position = sorted ? existing.findIndex((item) => item > name) : -1;
    withBraces.insertNamedImport(position === -1 ? existing.length : position, name);
  }
}

/**
 * Añade la prueba a un archivo abierto con ts-morph. Devuelve `'exists'` si
 * ya había una prueba con ese título (idempotencia) y no toca nada.
 */
export function addTestToFile(file: SourceFile, spec: AddTestSpec): 'added' | 'exists' {
  const names = vitestNames(file);
  const describes = vitestCalls(file, names, ['describe']);
  const target = (
    spec.describe === undefined
      ? // El describe principal: el primero de primer nivel, con un cuerpo { ... }, que se ejecute siempre y una vez.
        describes.find(
          (found) =>
            found.call.getParentIfKind(SyntaxKind.ExpressionStatement)?.getParent() === file &&
            bodyBlockOf(found.call) !== undefined &&
            isPlainDescribe(found),
        )
      : describes.find((found) => titleOf(found.call) === spec.describe && bodyBlockOf(found.call) !== undefined)
  )?.call;

  // Sin --describe la prueba se busca en todo el archivo; con él, solo dentro de ese describe.
  const scope: Node = spec.describe !== undefined && target !== undefined ? target : file;
  const tests = vitestCalls(file, names, ['it', 'test']);
  if (vitestCalls(scope, names, ['it', 'test']).some((found) => titleOf(found.call) === spec.name)) return 'exists';
  if (spec.describe !== undefined && target === undefined && tests.some((found) => titleOf(found.call) === spec.name)) {
    // El describe pedido no existe todavía, pero la prueba ya está en otro sitio.
    return 'exists';
  }

  const usesGlobals = describes.length > 0 || tests.length > 0;
  // Se respeta la costumbre del archivo: `test(...)` si es lo que importa o lo que usa en vez de `it(...)`.
  const importsIt = names.locals.has('it');
  const importsTest = names.locals.has('test');
  const usesTest =
    importsIt !== importsTest ? importsTest : tests.length > 0 && tests.every((found) => found.fn === 'test');
  const fn: VitestFn = usesTest ? 'test' : 'it';
  // Cómo se escribe cada función en ESTE archivo: su alias, `vt.it` o el nombre tal cual.
  const callee = (name: VitestFn): string =>
    names.locals.get(name) ?? (names.namespace === undefined ? name : `${names.namespace}.${name}`);

  const text = file.getFullText();
  const firstImport = file.getImportDeclarations()[0];
  const double = firstImport?.getModuleSpecifier().getText().startsWith('"') ?? false;
  const unit = indentUnit(text);

  const body = spec.body === undefined ? [] : bodyLines(spec.body);
  const isAsync = body.some((line) => /\bawait\b/.test(line.text));
  const testLines =
    spec.body === undefined
      ? // Sin cuerpo: queda como pendiente y vitest la lista como "todo".
        code(`${callee(fn)}.todo(${quote(spec.name, double)});`)
      : [
          ...code(`${callee(fn)}(${quote(spec.name, double)}, ${isAsync ? 'async ' : ''}() => {`),
          ...indent(body, unit),
          ...code('});'),
        ];

  const block = target === undefined ? undefined : bodyBlockOf(target);
  let next: string;
  if (target !== undefined && block !== undefined) {
    const close = block.getEnd() - 1; // Posición de la llave de cierre.
    const head = text.slice(0, close).trimEnd();
    const base = indentAt(text, target.getStart());
    const firstStatement = block.getFirstChildByKind(SyntaxKind.SyntaxList)?.getChildren()[0];
    const inner = firstStatement === undefined ? base + unit : indentAt(text, firstStatement.getStart());
    const separator = head.endsWith('{') ? '\n' : '\n\n';
    next = `${head}${separator}${join(indent(testLines, inner))}\n${base}${text.slice(close)}`;
  } else {
    const title = spec.describe ?? spec.fallbackDescribe;
    const head = text.trimEnd();
    const created = join([
      ...code(`${callee('describe')}(${quote(title, double)}, () => {`),
      ...indent(testLines, unit),
      ...code('});'),
    ]);
    next = `${head === '' ? '' : `${head}\n\n`}${created}\n`;
  }
  file.replaceWithText(next);

  // Solo hay que importar lo que se ha escrito con su nombre tal cual (ni alias ni `vt.`).
  const needed: string[] = [];
  if (callee(fn) === fn) needed.push(fn);
  if (block === undefined && callee('describe') === 'describe') needed.push('describe');
  // El cuerpo lo escribe el usuario: sus `expect` y `vi` van sin alias.
  if (body.some((line) => /\bexpect\b/.test(line.text))) needed.push('expect');
  if (body.some((line) => /\bvi\./.test(line.text))) needed.push('vi');
  ensureVitestImports(file, needed, usesGlobals);
  return 'added';
}

/** Comprueba que el cuerpo sea TypeScript válido antes de repartirlo por 200 archivos. */
function assertValidBody(body: string): void {
  if (body.trim() === '') throw new UsageError('El cuerpo de la prueba está vacío.', 'Quita --body para añadir un it.todo.');
  const project = createTsProject();
  const scratch = project.createSourceFile('cuerpo.ts', `async () => {\n${toLf(body)}\n};\n`);
  const [problem] = project.getProgram().getSyntacticDiagnostics(scratch);
  if (problem !== undefined) {
    const message = problem.getMessageText();
    const reason = typeof message === 'string' ? message : message.getMessageText();
    throw new UsageError(`El cuerpo de la prueba no es TypeScript válido: ${reason}`);
  }
}

function assertTitle(value: string, option: string): void {
  if (value.trim() === '') throw new UsageError(`--${option} no puede estar vacío.`);
  if (/[\r\n]/.test(value)) throw new UsageError(`--${option} debe caber en una sola línea.`);
}

export const commands = [
  defineCommand({
    name: 'mod add-test',
    summary: 'Añade un it(...) al index.test.ts de cada lambda.',
    usage: `mod add-test --name "<título>" [--body "<código>" | --body-file <archivo>] [--describe "<título>"]`,
    description:
      'Añade la prueba al final del primer describe de cada archivo de pruebas (o del describe indicado con --describe; si no existe, lo crea). ' +
      'Los describe.skip, describe.todo y describe.each no cuentan como "primer describe": ahí la prueba no se ejecutaría o se repetiría. ' +
      'Si ya existe un it o test con ese título no hace nada. Sin cuerpo añade un it.todo, que vitest lista como pendiente. ' +
      'Con cuerpo, añade a "import … from \'vitest\'" lo que falte (it, expect, vi) y usa async si el cuerpo tiene await. ' +
      'Respeta cómo importa vitest cada archivo: alias (it as spec) o namespace (vt.it).',
    options: {
      name: { type: 'string', description: 'Título de la prueba.', required: true, valueName: 'título' },
      body: { type: 'string', description: 'Código del cuerpo de la prueba. Por defecto, un TODO.', valueName: 'código' },
      'body-file': {
        type: 'string',
        description: 'Archivo con el código del cuerpo (cómodo si tiene varias líneas).',
        valueName: 'archivo',
      },
      describe: {
        type: 'string',
        description: 'Título del describe donde va la prueba. Por defecto, el primero del archivo.',
        valueName: 'título',
      },
    },
    examples: [
      `mod add-test --name "responde 400 sin cuerpo"`,
      `mod add-test --name "tiene cabecera JSON" --body "expect(true).toBe(true);" --write`,
      `mod add-test --name "valida el token" --body-file cuerpo.txt --describe "seguridad" --filter "user-*"`,
    ],
    writes: true,
    run(ctx) {
      const name = ctx.args.requireString('name');
      assertTitle(name, 'name');
      const describeTitle = ctx.args.string('describe');
      if (describeTitle !== undefined) assertTitle(describeTitle, 'describe');

      const bodyFile = ctx.args.string('body-file');
      let body = ctx.args.string('body');
      if (body !== undefined && bodyFile !== undefined) {
        throw new UsageError('--body y --body-file no se pueden usar a la vez.');
      }
      if (bodyFile !== undefined) {
        body = readTextIfExists(path.resolve(ctx.cwd, bodyFile));
        if (body === undefined) throw new UserError(`No existe el archivo de --body-file "${toPosix(bodyFile)}".`);
      }
      if (body !== undefined) assertValidBody(body);

      const ws = ctx.workspace();
      const lambdas = discoverLambdas(ws, { filter: ctx.common.filter });
      const files = resolveTargets(ws, 'tests', { filter: ctx.common.filter });
      const withoutTestFile = lambdas.filter((lambda) => !lambda.hasTest).map((lambda) => lambda.testPath);
      if (files.length === 0) {
        throw new UserError('No hay ningún archivo de pruebas que coincida.', {
          hint: `Cada lambda guarda sus pruebas en ${ws.config.testFile}. Revisa --filter.`,
        });
      }
      const lambdaByTest = new Map(lambdas.map((lambda) => [lambda.testPath, lambda.name]));

      const plan = ctx.plan();
      const ts = openTsProject(plan, files);
      const added: string[] = [];
      const alreadyPresent: string[] = [];
      for (const file of ts.sourceFiles) {
        const relPath = ts.relPath(file);
        const fallbackDescribe = lambdaByTest.get(relPath) ?? path.posix.basename(path.posix.dirname(relPath));
        const result = addTestToFile(file, { name, body, describe: describeTitle, fallbackDescribe });
        (result === 'added' ? added : alreadyPresent).push(relPath);
      }
      ts.stage();

      for (const testPath of withoutTestFile) {
        ctx.out.warn(`Aviso: se omite ${testPath}: la lambda no tiene archivo de pruebas.`);
      }
      if (alreadyPresent.length > 0) {
        ctx.out.print(`${plural(alreadyPresent.length, 'archivo ya tenía', 'archivos ya tenían')} la prueba "${name}".`);
      }

      return ctx.finish(plan, { extra: { added, alreadyPresent, withoutTestFile } });
    },
  }),
];
