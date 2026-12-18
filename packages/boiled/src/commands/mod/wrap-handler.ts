// Codemod: envuelve el handler de cada lambda con una función (withLogging, withErrorHandling…).
import type { Node as MorphNode, SourceFile } from 'ts-morph';
import { assertIdentifier, defineCommand, targetsFromContext } from '../../core/index.ts';
import { openTsProject, tsMorph } from '../../core/project.ts';
import { assertModuleSpecifier, ensureNamedImport } from '../../core/imports.ts';

const { Node, SyntaxKind } = tsMorph;

/**
 * ¿La expresión ya pasa por `wrapper`? Mira toda la cadena de envoltorios:
 * en `a(b(async () => {}))` tanto `a` como `b` cuentan como ya aplicados.
 */
function isWrappedWith(expression: MorphNode, wrapper: string): boolean {
  let current: MorphNode | undefined = expression;
  while (current !== undefined) {
    if (
      Node.isParenthesizedExpression(current) ||
      Node.isAsExpression(current) ||
      Node.isSatisfiesExpression(current)
    ) {
      current = current.getExpression();
    } else if (Node.isCallExpression(current)) {
      if (current.getExpression().getText() === wrapper) return true;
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

type Outcome = { status: 'wrapped' } | { status: 'already' } | { status: 'skipped'; reason: string };

/** Qué hay que reescribir: un trozo del archivo y el texto que lo sustituye. */
type Target = { start: number; end: number; text: string };

/** Decide, sin tocar nada, si el handler se puede envolver y cómo. */
function findTarget(file: SourceFile, exportName: string, wrapper: string): Target | Outcome {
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
    if (isWrappedWith(initializer, wrapper)) return { status: 'already' };
    // Se reutiliza el texto original tal cual: el cuerpo del handler no se reformatea.
    return {
      start: initializer.getStart(),
      end: initializer.getEnd(),
      text: `${wrapper}(${initializer.getText()})`,
    };
  }

  // Caso 2: export async function handler(…) { … }  →  export const handler = fn(async function handler(…) { … });
  if (fn === undefined) return { status: 'skipped', reason: `no exporta "${exportName}"` };
  if (fn.isDefaultExport()) return { status: 'skipped', reason: `"${exportName}" es un export default` };
  if (fn.getOverloads().length > 0) return { status: 'skipped', reason: `"${exportName}" tiene sobrecargas` };
  if (fn.getBody() === undefined) return { status: 'skipped', reason: `"${exportName}" no tiene cuerpo` };

  // Texto de la función sin "export": desde "async" (o "function") hasta la llave final.
  const kept = fn.getModifiers().filter((modifier) => modifier.getKind() !== SyntaxKind.ExportKeyword);
  const from = (kept[0] ?? fn.getFirstChildByKindOrThrow(SyntaxKind.FunctionKeyword)).getStart();
  const functionText = file.getFullText().slice(from, fn.getEnd());
  const exportPrefix = fn.hasExportKeyword() ? 'export ' : '';
  return {
    // getStart() deja fuera el JSDoc: el comentario de la función se conserva.
    start: fn.getStart(),
    end: fn.getEnd(),
    text: `${exportPrefix}const ${exportName} = ${wrapper}(${functionText});`,
  };
}

function wrapHandler(file: SourceFile, exportName: string, wrapper: string, moduleName: string): Outcome {
  const target = findTarget(file, exportName, wrapper);
  if ('status' in target) return target;

  // Primero el handler (está más abajo) y después el import: así las posiciones no se mueven.
  const before = file.getFullText();
  file.replaceText([target.start, target.end], target.text);
  const imported = ensureNamedImport(file, moduleName, { name: wrapper, alias: undefined });
  if (imported.status === 'conflict') {
    file.replaceWithText(before);
    return { status: 'skipped', reason: imported.reason };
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
      `Si ya está envuelto con esa función no hace nada.`,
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
