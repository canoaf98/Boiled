// Codemod: envuelve el handler de cada lambda con una función (withLogging, withErrorHandling…).
import type { Node as MorphNode, SourceFile } from 'ts-morph';
import { assertIdentifier, defineCommand, targetsFromContext } from '../../core/index.ts';
import { openTsProject, tsMorph } from '../../core/project.ts';
import { assertModuleSpecifier, ensureNamedImport, importsOf, localNameOf } from '../../core/imports.ts';

const { Node, SyntaxKind } = tsMorph;

/**
 * Formas de escribir el envoltorio que YA valen en este archivo, de la más
 * directa a la menos:
 *   import { withLogging } from '…'        →  withLogging
 *   import { withLogging as wl } from '…'  →  wl
 *   import * as shared from '…'            →  shared.withLogging
 */
function importedCallees(file: SourceFile, wrapper: string, moduleName: string): string[] {
  const direct: string[] = [];
  const aliases: string[] = [];
  const namespaces: string[] = [];
  for (const decl of importsOf(file, moduleName)) {
    // Un "import type" no se puede llamar.
    if (decl.isTypeOnly()) continue;
    for (const spec of decl.getNamedImports()) {
      if (spec.getName() !== wrapper || spec.isTypeOnly()) continue;
      const local = localNameOf(spec);
      (local === wrapper ? direct : aliases).push(local);
    }
    const namespace = decl.getNamespaceImport()?.getText();
    if (namespace !== undefined) namespaces.push(`${namespace}.${wrapper}`);
  }
  return [...direct, ...aliases, ...namespaces];
}

/**
 * ¿La expresión ya pasa por el envoltorio? `callees` son las formas de
 * llamarlo (`withLogging`, su alias, `shared.withLogging`). Mira toda la cadena:
 * en `a(b(async () => {}))` tanto `a` como `b` cuentan como ya aplicados.
 */
function isWrappedWith(expression: MorphNode, callees: readonly string[]): boolean {
  let current: MorphNode | undefined = expression;
  while (current !== undefined) {
    if (
      Node.isParenthesizedExpression(current) ||
      Node.isAsExpression(current) ||
      Node.isSatisfiesExpression(current)
    ) {
      current = current.getExpression();
    } else if (Node.isCallExpression(current)) {
      if (callees.includes(current.getExpression().getText().replace(/\s+/g, ''))) return true;
      current = current.getArguments()[0];
    } else {
      return false;
    }
  }
  return false;
}

/** ¿Está `name` en un `export { name }` local (sin `from`)? */
function isExportedByList(file: SourceFile, name: string): boolean {
  return file
    .getExportDeclarations()
    .filter((decl) => decl.getModuleSpecifier() === undefined)
    .some((decl) => decl.getNamedExports().some((spec) => spec.getName() === name));
}

/** Nodos cuyo código no se ejecuta al cargar el módulo, sino cuando alguien los llama. */
function isDeferred(node: MorphNode): boolean {
  return (
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isFunctionDeclaration(node) ||
    Node.isMethodDeclaration(node) ||
    Node.isConstructorDeclaration(node) ||
    Node.isGetAccessorDeclaration(node) ||
    Node.isSetAccessorDeclaration(node)
  );
}

/**
 * Línea del primer uso de la función ANTES de su declaración, al cargar el
 * módulo. Con `function` eso funciona (se "eleva": hoisting); con `const` no:
 * daría "Cannot access 'handler' before initialization".
 */
function firstEarlyUse(file: SourceFile, fn: tsMorph.FunctionDeclaration, name: string): number | undefined {
  const limit = fn.getStart();
  for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.getStart() >= limit) break;
    if (id.getText() !== name) continue;
    const parent = id.getParent();
    // No son usos del valor: `x.handler`, la clave de `{ handler: 1 }`, `export { handler }` y los tipos.
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) continue;
    if (Node.isPropertyAssignment(parent) && parent.getNameNode() === id) continue;
    if (Node.isExportSpecifier(parent) || Node.isImportSpecifier(parent)) continue;
    if (id.getFirstAncestor((ancestor) => Node.isTypeNode(ancestor) || Node.isTypeAliasDeclaration(ancestor) || Node.isInterfaceDeclaration(ancestor)) !== undefined) continue;
    // Dentro de otra función el uso llega más tarde, cuando se la llame.
    if (id.getFirstAncestor(isDeferred) !== undefined) continue;
    return id.getStartLineNumber();
  }
  return undefined;
}

type Outcome = { status: 'wrapped' } | { status: 'already' } | { status: 'skipped'; reason: string };

/** Qué hay que reescribir: un trozo del archivo y el texto que lo sustituye. */
type Target = { start: number; end: number; text: string };

/**
 * Decide, sin tocar nada, si el handler se puede envolver y cómo.
 * `callee` es el texto con el que se llama al envoltorio (`withLogging`, `wl`…).
 */
function findTarget(
  file: SourceFile,
  exportName: string,
  callee: string,
  known: readonly string[],
): Target | Outcome {
  const variable = file.getVariableDeclaration(exportName);
  const fn = file.getFunction(exportName);
  const exported =
    (variable?.isExported() ?? false) || (fn?.isExported() ?? false) || isExportedByList(file, exportName);

  if ((variable === undefined && fn === undefined) || !exported) {
    return { status: 'skipped', reason: `no exporta "${exportName}" como const ni como function` };
  }

  // Caso 1: export const handler = … / export const handler: Tipo = …
  if (variable !== undefined) {
    const initializer = variable.getInitializer();
    if (initializer === undefined) return { status: 'skipped', reason: `"${exportName}" no tiene valor inicial` };
    if (isWrappedWith(initializer, known)) return { status: 'already' };
    // Se reutiliza el texto original tal cual: el cuerpo del handler no se reformatea.
    return {
      start: initializer.getStart(),
      end: initializer.getEnd(),
      text: `${callee}(${initializer.getText()})`,
    };
  }

  // Caso 2: export async function handler(…) { … }  →  export const handler = fn(async function handler(…) { … });
  if (fn === undefined) return { status: 'skipped', reason: `no exporta "${exportName}"` };
  if (fn.isDefaultExport()) return { status: 'skipped', reason: `"${exportName}" es un export default` };
  if (fn.getOverloads().length > 0) return { status: 'skipped', reason: `"${exportName}" tiene sobrecargas` };
  if (fn.getBody() === undefined) return { status: 'skipped', reason: `"${exportName}" no tiene cuerpo` };
  const earlyUse = firstEarlyUse(file, fn, exportName);
  if (earlyUse !== undefined) {
    return {
      status: 'skipped',
      reason:
        `"${exportName}" se usa en la línea ${earlyUse}, antes de declararse; como const dejaría de funcionar ` +
        '(mueve ese uso debajo de la función y repite)',
    };
  }

  // Texto de la función sin "export": desde "async" (o "function") hasta la llave final.
  const kept = fn.getModifiers().filter((modifier) => modifier.getKind() !== SyntaxKind.ExportKeyword);
  const from = (kept[0] ?? fn.getFirstChildByKindOrThrow(SyntaxKind.FunctionKeyword)).getStart();
  const functionText = file.getFullText().slice(from, fn.getEnd());
  const exportPrefix = fn.hasExportKeyword() ? 'export ' : '';
  return {
    // getStart() deja fuera el JSDoc: el comentario de la función se conserva.
    start: fn.getStart(),
    end: fn.getEnd(),
    text: `${exportPrefix}const ${exportName} = ${callee}(${functionText});`,
  };
}

function wrapHandler(file: SourceFile, exportName: string, wrapper: string, moduleName: string): Outcome {
  // Si el archivo ya importa el envoltorio (aunque sea con alias o por namespace) se reutiliza.
  const available = importedCallees(file, wrapper, moduleName);
  const reused = available[0];
  const target = findTarget(file, exportName, reused ?? wrapper, [wrapper, ...available]);
  if ('status' in target) return target;

  // Primero el handler (está más abajo) y después el import: así las posiciones no se mueven.
  const before = file.getFullText();
  file.replaceText([target.start, target.end], target.text);
  if (reused !== undefined) return { status: 'wrapped' };
  const added = ensureNamedImport(file, moduleName, { name: wrapper, alias: undefined });
  if (added.status === 'conflict') {
    file.replaceWithText(before);
    return { status: 'skipped', reason: added.reason };
  }
  return { status: 'wrapped' };
}

export const commands = [
  defineCommand({
    name: 'mod wrap-handler',
    summary: 'Envuelve el handler de cada lambda con una función.',
    usage: 'mod wrap-handler --with <fn> --from <módulo> [--export <nombre>]',
    description:
      `Convierte "export const handler = async (…) => {…}" en "export const handler = fn(async (…) => {…})" y añade el import. ` +
      `También entiende "export const handler: Tipo = …" y "export async function handler(…) {…}" (que pasa a ser una const). ` +
      `Si ya está envuelto con esa función (también importada con alias o como namespace.fn) no hace nada. ` +
      `Una function que se usa antes de declararse se omite con un aviso: como const dejaría de funcionar.`,
    options: {
      with: { type: 'string', description: 'Función envoltorio, p. ej. withLogging.', required: true, valueName: 'fn' },
      from: { type: 'string', description: 'Módulo que exporta el envoltorio, p. ej. @boiled/shared.', required: true, valueName: 'módulo' },
      export: { type: 'string', description: 'Nombre del export a envolver. Por defecto, handlerExport de boiled.config.json.', valueName: 'nombre' },
    },
    examples: [
      'mod wrap-handler --with withLogging --from @boiled/shared',
      `mod wrap-handler --with withErrorHandling --from @boiled/shared --filter "user-*" --write`,
    ],
    writes: true,
    run(ctx) {
      const wrapper = ctx.args.requireString('with');
      const moduleName = ctx.args.requireString('from');
      assertIdentifier(wrapper, 'función (--with)');
      assertModuleSpecifier(moduleName, 'from');

      const ws = ctx.workspace();
      const exportName = ctx.args.string('export') ?? ws.config.handlerExport;
      assertIdentifier(exportName, 'export (--export)');

      const plan = ctx.plan();
      const ts = openTsProject(plan, targetsFromContext(ctx, 'handlers'));
      for (const file of ts.sourceFiles) {
        const outcome = wrapHandler(file, exportName, wrapper, moduleName);
        if (outcome.status === 'skipped') {
          ctx.out.warn(`Aviso: ${ts.relPath(file)}: ${outcome.reason}. Se omite.`);
        }
      }
      ts.stage();
      return ctx.finish(plan);
    },
  }),
];
