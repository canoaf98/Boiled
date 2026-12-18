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

/** `it`, `it.only`, `describe.each(...)(...)`… → el nombre de la izquierda del todo. */
function rootName(call: CallExpression): string | undefined {
  let expression: Node = call.getExpression();
  for (;;) {
    if (expression.isKind(SyntaxKind.PropertyAccessExpression) || expression.isKind(SyntaxKind.CallExpression)) {
      expression = expression.getExpression();
    } else {
      return expression.isKind(SyntaxKind.Identifier) ? expression.getText() : undefined;
    }
  }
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

function callsNamed(scope: Node, names: readonly string[]): CallExpression[] {
  return scope.getDescendantsOfKind(SyntaxKind.CallExpression).filter((call) => {
    const name = rootName(call);
    return name !== undefined && names.includes(name);
  });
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

/** Quita líneas vacías de los extremos y la sangría común. */
export function dedent(code: string): string[] {
  const lines = toLf(code).split('\n').map((line) => line.trimEnd());
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines.at(-1) === '') lines.pop();
  const indents = lines.filter((line) => line !== '').map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0);
  const common = indents.length === 0 ? 0 : Math.min(...indents);
  return lines.map((line) => line.slice(common));
}

function quote(text: string, double: boolean): string {
  const mark = double ? '"' : "'";
  return mark + text.replaceAll('\\', '\\\\').replaceAll(mark, `\\${mark}`) + mark;
}

function indentLines(lines: readonly string[], indent: string): string {
  return lines.map((line) => (line === '' ? '' : indent + line)).join('\n');
}

/** Añade nombres al `import { ... } from 'vitest'` respetando el orden alfabético si lo había. */
function ensureVitestImports(file: SourceFile, names: readonly string[], usesGlobals: boolean): void {
  const declaration = file.getImportDeclaration(
    (item) => item.getModuleSpecifierValue() === 'vitest' && !item.isTypeOnly(),
  );
  if (declaration === undefined) {
    // Sin import y con describe/it ya en uso: el proyecto usa los globales de vitest.
    if (usesGlobals) return;
    file.insertImportDeclaration(0, { moduleSpecifier: 'vitest', namedImports: [...new Set(names)].sort() });
    return;
  }
  if (declaration.getNamespaceImport() !== undefined) return;
  for (const name of names) {
    const existing = declaration.getNamedImports().map((item) => item.getName());
    if (existing.includes(name)) continue;
    const sorted = existing.every((item, index) => index === 0 || (existing[index - 1] ?? '') <= item);
    const position = sorted ? existing.findIndex((item) => item > name) : -1;
    declaration.insertNamedImport(position === -1 ? existing.length : position, name);
  }
}

/**
 * Añade la prueba a un archivo abierto con ts-morph. Devuelve `'exists'` si
 * ya había una prueba con ese título (idempotencia) y no toca nada.
 */
export function addTestToFile(file: SourceFile, spec: AddTestSpec): 'added' | 'exists' {
  const describes = callsNamed(file, ['describe']);
  const target =
    spec.describe === undefined
      ? // El describe principal: el primero de primer nivel con un cuerpo { ... }.
        describes.find(
          (call) => call.getParentIfKind(SyntaxKind.ExpressionStatement)?.getParent() === file && bodyBlockOf(call) !== undefined,
        )
      : describes.find((call) => titleOf(call) === spec.describe && bodyBlockOf(call) !== undefined);

  // Sin --describe la prueba se busca en todo el archivo; con él, solo dentro de ese describe.
  const scope: Node = spec.describe !== undefined && target !== undefined ? target : file;
  const tests = callsNamed(file, ['it', 'test']);
  if (callsNamed(scope, ['it', 'test']).some((call) => titleOf(call) === spec.name)) return 'exists';
  if (spec.describe !== undefined && target === undefined && tests.some((call) => titleOf(call) === spec.name)) {
    // El describe pedido no existe todavía, pero la prueba ya está en otro sitio.
    return 'exists';
  }

  const vitestImport = file.getImportDeclaration((item) => item.getModuleSpecifierValue() === 'vitest');
  const imported = vitestImport?.getNamedImports().map((item) => item.getName()) ?? [];
  const usesGlobals = describes.length > 0 || tests.length > 0;
  // Se respeta la costumbre del archivo: `test(...)` si es lo que usa en vez de `it(...)`.
  const usesTest =
    vitestImport === undefined
      ? tests.length > 0 && tests.every((call) => rootName(call) === 'test')
      : imported.includes('test') && !imported.includes('it');
  const fn = usesTest ? 'test' : 'it';

  const text = file.getFullText();
  const firstImport = file.getImportDeclarations()[0];
  const double = firstImport?.getModuleSpecifier().getText().startsWith('"') ?? false;
  const unit = indentUnit(text);

  const bodyLines = spec.body === undefined ? [] : dedent(spec.body);
  const isAsync = bodyLines.some((line) => /\bawait\b/.test(line));
  const testLines =
    spec.body === undefined
      ? // Sin cuerpo: queda como pendiente y vitest la lista como "todo".
        [`${fn}.todo(${quote(spec.name, double)});`]
      : [
          `${fn}(${quote(spec.name, double)}, ${isAsync ? 'async ' : ''}() => {`,
          ...bodyLines.map((line) => (line === '' ? '' : unit + line)),
          '});',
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
    next = `${head}${separator}${indentLines(testLines, inner)}\n${base}${text.slice(close)}`;
  } else {
    const title = spec.describe ?? spec.fallbackDescribe;
    const head = text.trimEnd();
    const created = [`describe(${quote(title, double)}, () => {`, indentLines(testLines, unit), '});'].join('\n');
    next = `${head === '' ? '' : `${head}\n\n`}${created}\n`;
  }
  file.replaceWithText(next);

  const needed = [fn];
  if (block === undefined) needed.push('describe');
  if (bodyLines.some((line) => /\bexpect\b/.test(line))) needed.push('expect');
  if (bodyLines.some((line) => /\bvi\./.test(line))) needed.push('vi');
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
      'Si ya existe un it o test con ese título no hace nada. Sin cuerpo añade un it.todo, que vitest lista como pendiente. ' +
      'Con cuerpo, añade a "import … from \'vitest\'" lo que falte (it, expect, vi) y usa async si el cuerpo tiene await.',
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
