// `boiled find function|import|call|export`: búsquedas que ENTIENDEN el
// código. A diferencia de `find text`, no se confunden con comentarios ni
// con cadenas: `find call log` no encuentra `// log(...)`.
import { readFileSync } from 'node:fs';
import {
  CLI,
  CODE_TARGET_KINDS,
  type CommandContext,
  defineCommand,
  stripBom,
  targetOption,
  targetsFromContext,
  UsageError,
} from '../../core/index.ts';
// ts-morph es pesado: se importa directamente, no desde core/index.ts.
import { createTsProject, tsMorph } from '../../core/project.ts';
import {
  contextOption,
  countOption,
  type Match,
  readContext,
  reportMatches,
  splitLines,
  withContext,
} from './shared.ts';

const { Node } = tsMorph;
type AstNode = tsMorph.Node;
type SourceFile = tsMorph.SourceFile;

/** Una búsqueda por AST: recibe un archivo ya parseado y devuelve los nodos encontrados. */
type Finder = (file: SourceFile, name: string) => AstNode[];

/**
 * ¿La expresión es una función? Vale la función directa (`() => {}`,
 * `function () {}`) y la envuelta en llamadas: `withLogging(async () => {})`,
 * que es justo lo que genera `boiled new lambda`.
 */
function isFunctionValue(expression: AstNode | undefined): boolean {
  let current = expression;
  // Se quitan paréntesis, `as Tipo`, `satisfies Tipo` y `!`.
  while (
    current !== undefined &&
    (Node.isParenthesizedExpression(current) ||
      Node.isAsExpression(current) ||
      Node.isSatisfiesExpression(current) ||
      Node.isNonNullExpression(current))
  ) {
    current = current.getExpression();
  }
  if (current === undefined) return false;
  if (Node.isArrowFunction(current) || Node.isFunctionExpression(current)) return true;
  // Envoltorio: basta con que algún argumento sea (o envuelva) una función.
  return Node.isCallExpression(current) && current.getArguments().some((arg) => isFunctionValue(arg));
}

/**
 * Dónde se declara una función llamada `name`, a cualquier profundidad:
 * - `function nombre() {}`
 * - `const nombre = () => {}` y `const nombre = envoltorio(() => {})`
 * - métodos de clase o de objeto: `nombre() {}`
 * - propiedades con una función: `nombre: () => {}` o `nombre = () => {}` en una clase
 */
export const findFunctions: Finder = (file, name) => {
  const found: AstNode[] = [];
  file.forEachDescendant((node) => {
    if (Node.isFunctionDeclaration(node)) {
      if (node.getName() === name) found.push(node.getNameNode() ?? node);
    } else if (Node.isVariableDeclaration(node) || Node.isPropertyAssignment(node) || Node.isPropertyDeclaration(node)) {
      if (node.getName() === name && isFunctionValue(node.getInitializer())) found.push(node.getNameNode());
    } else if (Node.isMethodDeclaration(node)) {
      if (node.getName() === name && node.hasBody()) found.push(node.getNameNode());
    }
  });
  return found;
};

/** ¿Es `specifier` el módulo buscado o una ruta dentro de él (`lodash/get`)? */
function isModule(specifier: string, wanted: string): boolean {
  return specifier === wanted || (!wanted.startsWith('.') && specifier.startsWith(`${wanted}/`));
}

/** Texto de un literal de cadena: `'mod'`, `"mod"` o `\`mod\`` (plantilla sin `${}`). */
function literalText(node: AstNode | undefined): string | undefined {
  if (node === undefined) return undefined;
  return Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node) ? node.getLiteralValue() : undefined;
}

/**
 * Imports de un módulo (`@boiled/shared`) o de un símbolo (`jsonResponse`):
 * sirve el nombre original y también el alias (`import { a as b }`).
 *
 * Cuenta todas las formas de depender de un módulo: `import … from`, las
 * reexportaciones (`export { a } from`, `export * from`: así aparecen los
 * barriles), `import('módulo')`, `require('módulo')` e `import x = require('módulo')`.
 */
export const findImports: Finder = (file, name) => {
  const found: AstNode[] = [];
  for (const declaration of file.getImportDeclarations()) {
    if (isModule(declaration.getModuleSpecifierValue(), name)) {
      found.push(declaration);
      continue;
    }
    const symbols = [
      declaration.getDefaultImport()?.getText(),
      declaration.getNamespaceImport()?.getText(),
      ...declaration.getNamedImports().flatMap((item) => [item.getName(), item.getAliasNode()?.getText()]),
    ];
    if (symbols.includes(name)) found.push(declaration);
  }
  // Reexportar (`export { a } from 'módulo'`, `export * from 'módulo'`) también es depender de él.
  for (const declaration of file.getExportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (specifier === undefined) continue; // `export { a }` a secas no importa nada.
    if (isModule(specifier, name) || declaration.getNamedExports().some((item) => item.getName() === name)) {
      found.push(declaration);
    }
  }
  // `await import('módulo')` y `require('módulo')` también son importar.
  file.forEachDescendant((node) => {
    if (Node.isImportEqualsDeclaration(node)) {
      // `import fs = require('fs')`.
      const reference = node.getModuleReference();
      const specifier = Node.isExternalModuleReference(reference) ? literalText(reference.getExpression()) : undefined;
      if (specifier !== undefined && isModule(specifier, name)) found.push(node);
      return;
    }
    if (!Node.isCallExpression(node)) return;
    const callee = node.getExpression();
    const isRequire = Node.isIdentifier(callee) && callee.getText() === 'require';
    if (!Node.isImportExpression(callee) && !isRequire) return;
    const specifier = literalText(node.getArguments()[0]);
    if (specifier !== undefined && isModule(specifier, name)) found.push(node);
  });
  return found;
};

/**
 * Llamadas a una función: `fn()`, `objeto.fn()` y, si el nombre lleva punto,
 * la expresión exacta (`console.log`).
 */
export const findCalls: Finder = (file, name) => {
  const found: AstNode[] = [];
  file.forEachDescendant((node) => {
    if (!Node.isCallExpression(node)) return;
    const callee = node.getExpression();
    const matches = name.includes('.')
      ? callee.getText().replace(/\s+/g, '') === name
      : (Node.isIdentifier(callee) && callee.getText() === name) ||
        (Node.isPropertyAccessExpression(callee) && callee.getName() === name);
    if (matches) found.push(Node.isPropertyAccessExpression(callee) ? callee.getNameNode() : callee);
  });
  return found;
};

/**
 * Los identificadores que declara un nombre de variable. Casi siempre es uno
 * (`const x`), pero una desestructuración declara varios:
 * `const { a, b: [c, ...d] } = …` declara `a`, `c` y `d`.
 */
function bindingNames(nameNode: AstNode): AstNode[] {
  if (Node.isObjectBindingPattern(nameNode) || Node.isArrayBindingPattern(nameNode)) {
    return nameNode
      .getElements()
      .flatMap((element) => (Node.isBindingElement(element) ? bindingNames(element.getNameNode()) : []));
  }
  return [nameNode];
}

/**
 * Exports con nombre: `export const x`, `export const { x } = …`, `export function x`,
 * `export { a as x }`, `export type x`… `default` encuentra los `export default`.
 */
export const findExports: Finder = (file, name) => {
  const found: AstNode[] = [];
  for (const statement of file.getStatements()) {
    if (Node.isExportDeclaration(statement)) {
      // `export { a, b as c }` y `export { a } from './x.ts'`: manda el nombre público.
      for (const item of statement.getNamedExports()) {
        const alias = item.getAliasNode();
        if ((alias?.getText() ?? item.getName()) === name) found.push(alias ?? item.getNameNode());
      }
      if (statement.getNamespaceExport()?.getName() === name) found.push(statement);
    } else if (Node.isExportAssignment(statement)) {
      // `export default <expresión>`.
      if (name === 'default' && !statement.isExportEquals()) found.push(statement);
    } else if (Node.isVariableStatement(statement)) {
      if (!statement.isExported()) continue;
      for (const declaration of statement.getDeclarations()) {
        // Con desestructuración (`export const { a, b } = …`) cada nombre es un export.
        for (const nameNode of bindingNames(declaration.getNameNode())) {
          if (nameNode.getText() === name) found.push(nameNode);
        }
      }
    } else if (Node.isExportable(statement) && statement.isExported()) {
      // function, class, interface, type, enum.
      const ownName = Node.hasName(statement) || Node.isNameable(statement) ? statement.getName() : undefined;
      // Solo cuenta el `default` escrito en la propia declaración.
      const isDefault = Node.isModifierable(statement) && statement.hasDefaultKeyword();
      if (ownName === name || (isDefault && name === 'default')) {
        const nameNode = Node.hasName(statement) || Node.isNameable(statement) ? statement.getNameNode() : undefined;
        found.push(nameNode ?? statement);
      }
    }
  }
  return found;
};

/**
 * Parsea solo los archivos que contienen el texto buscado: descartar el
 * resto con un `includes` es lo que hace que 200 lambdas tarden un instante.
 */
function searchAst(ctx: CommandContext, files: readonly string[], name: string, finder: Finder): Match[] {
  const ws = ctx.workspace();
  const context = readContext(ctx);
  // Para `console.log` basta con que el archivo contenga `log`.
  const needle = name.includes('.') && !name.includes('/') ? (name.split('.').at(-1) ?? name) : name;
  const project = createTsProject();
  const matches: Match[] = [];

  for (const file of files) {
    // Sin BOM: si no, la columna de la primera línea saldría desplazada.
    const text = stripBom(readFileSync(ws.abs(file), 'utf8'));
    if (!text.includes(needle)) continue;
    const sourceFile = project.createSourceFile(ws.abs(file), text, { overwrite: true });
    const nodes = finder(sourceFile, name);
    if (nodes.length > 0) {
      const lines = splitLines(text);
      const seen = new Set<number>();
      for (const node of nodes) {
        const start = node.getStart();
        if (seen.has(start)) continue;
        seen.add(start);
        const { line, column } = sourceFile.getLineAndColumnAtPos(start);
        matches.push(withContext({ file, line, column, text: lines[line - 1] ?? '' }, lines, context));
      }
    }
    // Se suelta el archivo para no acumular 600 árboles en memoria.
    project.removeSourceFile(sourceFile);
  }
  return matches.sort(
    (a, b) => a.file.localeCompare(b.file, 'en') || a.line - b.line || a.column - b.column,
  );
}

function requireName(ctx: CommandContext, label: string): string {
  const name = ctx.args.positional(0).trim();
  if (name === '') throw new UsageError(`El nombre de ${label} no puede estar vacío.`);
  if (/\s/.test(name)) {
    throw new UsageError(
      `"${name}" no es un nombre válido: no puede llevar espacios.`,
      `Para buscar un texto cualquiera usa: ${CLI} find text "<regex>"`,
    );
  }
  return name;
}

function runFinder(ctx: CommandContext, label: string, what: (name: string) => string, finder: Finder): void {
  const name = requireName(ctx, label);
  const files = targetsFromContext(ctx, 'sources');
  const matches = searchAst(ctx, files, name, finder);
  reportMatches(ctx, matches, { count: ctx.args.flag('count'), what: what(name), searched: files.length });
}

const DESCRIPTION =
  'Analiza el código con ts-morph (no es una búsqueda de texto) y muestra ruta:línea:columna de cada resultado. ' +
  'Respeta --filter y --json; --count agrupa por lambda, web o paquete.';

const options = {
  context: contextOption,
  count: countOption,
  target: targetOption('sources', CODE_TARGET_KINDS),
};

export const commands = [
  defineCommand({
    name: 'find function',
    summary: 'Busca dónde se declara una función.',
    usage: 'find function <nombre> [--count] [--context <N>] [--target <conjunto>]',
    description: DESCRIPTION,
    positionals: [
      {
        name: 'nombre',
        description:
          'Nombre exacto de la función: declaración, constante con función (también envuelta, como withLogging(async () => …)) o método.',
      },
    ],
    options,
    examples: [
      'find function handler',
      'find function formatDate --json',
      'find function handler --count',
    ],
    writes: false,
    run(ctx) {
      runFinder(ctx, 'la función', (name) => `la función "${name}"`, findFunctions);
    },
  }),
  defineCommand({
    name: 'find import',
    summary: 'Busca qué archivos importan (o reexportan) un módulo o un símbolo.',
    usage: 'find import <módulo> [--count] [--context <N>] [--target <conjunto>]',
    description:
      `${DESCRIPTION} Sirve tanto el módulo (@boiled/shared) como un símbolo importado (jsonResponse). ` +
      `Cuenta también las reexportaciones (export … from), import('…') y require('…').`,
    positionals: [
      { name: 'módulo', description: 'Módulo tal y como aparece en el import, p. ej. @boiled/shared, o un símbolo importado.' },
    ],
    options,
    examples: [
      'find import @boiled/shared',
      'find import aws-lambda --target handlers',
      'find import jsonResponse --count',
    ],
    writes: false,
    run(ctx) {
      runFinder(ctx, 'el módulo', (name) => `ningún import de "${name}"`, findImports);
    },
  }),
  defineCommand({
    name: 'find call',
    summary: 'Busca dónde se llama a una función.',
    usage: 'find call <función> [--count] [--context <N>] [--target <conjunto>]',
    description: `${DESCRIPTION} Encuentra fn() y objeto.fn(); con punto (console.log) busca esa expresión exacta.`,
    positionals: [
      { name: 'función', description: 'Nombre de la función llamada, p. ej. jsonResponse.' },
    ],
    options,
    examples: [
      'find call jsonResponse',
      `find call withLogging --filter "user-*"`,
      'find call console.log --count',
    ],
    writes: false,
    run(ctx) {
      runFinder(ctx, 'la función', (name) => `ninguna llamada a "${name}"`, findCalls);
    },
  }),
  defineCommand({
    name: 'find export',
    summary: 'Busca qué archivos exportan un nombre.',
    usage: 'find export <nombre> [--count] [--context <N>] [--target <conjunto>]',
    description: `${DESCRIPTION} Usa "default" para encontrar los export default.`,
    positionals: [
      { name: 'nombre', description: 'Nombre exportado, p. ej. handler.' },
    ],
    options,
    examples: [
      'find export handler',
      'find export App --target webs',
      'find export default --target webs',
    ],
    writes: false,
    run(ctx) {
      runFinder(ctx, 'el export', (name) => `ningún export "${name}"`, findExports);
    },
  }),
];
