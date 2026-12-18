// Codemod: renombra una función y la sigue por los imports/exports del monorepo.
//
// Cómo funciona, en tres pasos:
//   1. Busca los archivos que DECLARAN la función (function o const en el ámbito del módulo).
//   2. Sigue los `export { … } from` y `export * from` para saber qué módulos la ofrecen.
//   3. En cada archivo que la importa de uno de esos módulos renombra el import y sus usos.
// Dentro de cada archivo el renombrado lo hace TypeScript (entiende ámbitos y variables
// locales con el mismo nombre); el salto ENTRE archivos lo decide este comando.
import path from 'node:path';
import type { SourceFile } from 'ts-morph';
import {
  assertIdentifier,
  CODE_TARGET_KINDS,
  defineCommand,
  discoverUnits,
  targetOption,
  targetsFromContext,
  UsageError,
  UserError,
} from '../../core/index.ts';
import { addBindingNames, moduleScopeNames, setLiteralValue } from '../../core/imports.ts';
import { createTsProject, tsMorph } from '../../core/project.ts';

const { Node, SyntaxKind } = tsMorph;

type Declaration = tsMorph.FunctionDeclaration | tsMorph.VariableDeclaration;

/** Declaraciones de `name` en el ámbito del módulo: `function name` o `const name = …`. */
function declarationsOf(file: SourceFile, name: string): Declaration[] {
  const found: Declaration[] = [];
  const fn = file.getFunction(name);
  if (fn !== undefined) found.push(fn);
  const variable = file.getVariableDeclaration(name);
  if (variable !== undefined) found.push(variable);
  return found;
}

/** ¿El archivo exporta `name` con ese mismo nombre? */
function exportsByName(file: SourceFile, name: string): boolean {
  if (declarationsOf(file, name).some((decl) => decl.isExported() && !decl.isDefaultExport())) return true;
  return file
    .getExportDeclarations()
    .filter((decl) => decl.getModuleSpecifier() === undefined)
    .some((decl) =>
      decl.getNamedExports().some((spec) => spec.getName() === name && spec.getAliasNode() === undefined),
    );
}

/** Rutas a las que puede referirse un import relativo como `./utils` o `./utils.js`. */
function relativeCandidates(fromFile: string, specifier: string): string[] {
  const base = path.posix.join(path.posix.dirname(fromFile), specifier);
  const withoutJs = base.replace(/\.(m|c)?jsx?$/, '');
  return [
    base,
    `${withoutJs}.ts`,
    `${withoutJs}.tsx`,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ];
}

/** ¿El nombre de variable o parámetro `nameNode` (quizá desestructurado) declara `name`? */
function binds(nameNode: tsMorph.Node, name: string): boolean {
  const names = new Set<string>();
  addBindingNames(nameNode, names);
  return names.has(name);
}

/** Lo que `scope` declara con el nombre `name`: parámetro, variable, función o clase local. */
function localDeclaration(scope: tsMorph.Node, name: string): tsMorph.Node | undefined {
  if (Node.isParametered(scope)) {
    const param = scope.getParameters().find((item) => binds(item.getNameNode(), name));
    if (param !== undefined) return param;
  }
  if ((Node.isFunctionExpression(scope) || Node.isClassExpression(scope)) && scope.getName() === name) return scope;
  if (Node.isCatchClause(scope)) {
    const variable = scope.getVariableDeclaration();
    if (variable !== undefined && binds(variable.getNameNode(), name)) return variable;
  }
  if (Node.isForStatement(scope) || Node.isForOfStatement(scope) || Node.isForInStatement(scope)) {
    const initializer = scope.getInitializer();
    if (initializer !== undefined && Node.isVariableDeclarationList(initializer)) {
      const variable = initializer.getDeclarations().find((item) => binds(item.getNameNode(), name));
      if (variable !== undefined) return variable;
    }
  }
  if (Node.isStatemented(scope)) {
    for (const statement of scope.getStatements()) {
      if (Node.isVariableStatement(statement)) {
        const variable = statement.getDeclarations().find((item) => binds(item.getNameNode(), name));
        if (variable !== undefined) return variable;
      } else if ((Node.isFunctionDeclaration(statement) || Node.isClassDeclaration(statement)) && statement.getName() === name) {
        return statement;
      }
    }
  }
  return undefined;
}

/**
 * Si entre `reference` y el ámbito del módulo hay una variable, parámetro o
 * función local llamada `name`, devuelve su línea. Renombrar la referencia a
 * `name` haría que apuntase a ESA variable y no a la función renombrada.
 */
function shadowLine(reference: tsMorph.Node, name: string): number | undefined {
  for (let scope = reference.getParent(); scope !== undefined && !Node.isSourceFile(scope); scope = scope.getParent()) {
    const found = localDeclaration(scope, name);
    if (found !== undefined) return found.getStartLineNumber();
  }
  return undefined;
}

/** Los objetos `{ … }` que devuelve la factoría de un `vi.mock('módulo', () => ({ … }))`. */
function returnedObjects(factory: tsMorph.Node | undefined): tsMorph.ObjectLiteralExpression[] {
  if (factory === undefined || (!Node.isArrowFunction(factory) && !Node.isFunctionExpression(factory))) return [];
  const unwrap = (node: tsMorph.Node | undefined): tsMorph.ObjectLiteralExpression[] => {
    let current = node;
    while (current !== undefined && Node.isParenthesizedExpression(current)) current = current.getExpression();
    return current !== undefined && Node.isObjectLiteralExpression(current) ? [current] : [];
  };
  const body = factory.getBody();
  if (!Node.isBlock(body)) return unwrap(body);
  return body.getDescendantsOfKind(SyntaxKind.ReturnStatement).flatMap((statement) => unwrap(statement.getExpression()));
}

const MOCK_CALL = /^(vi|jest)\.(mock|doMock)$/;

/**
 * Sitios donde `name` aparece como PROPIEDAD (`x.name`, `{ name: … }`,
 * `const { name } = …`, `vi.spyOn(x, 'name')`). Tras renombrar, lo que quede
 * así junto a un import dinámico o un mock es sospechoso de haberse quedado atrás.
 */
function propertyUses(file: SourceFile, name: string, offersIt: (specifier: string) => boolean): number[] {
  const lines = new Set<number>();
  for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.getText() !== name) continue;
    // Dentro del mock de OTRO módulo, una clave con ese nombre no tiene nada que ver.
    const mock = id.getFirstAncestor(
      (ancestor) => Node.isCallExpression(ancestor) && MOCK_CALL.test(ancestor.getExpression().getText()),
    );
    const mocked = mock !== undefined && Node.isCallExpression(mock) ? mock.getArguments()[0] : undefined;
    if (mocked !== undefined && Node.isStringLiteral(mocked) && !offersIt(mocked.getLiteralValue())) continue;
    const parent = id.getParent();
    const isProperty =
      (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) ||
      ((Node.isPropertyAssignment(parent) || Node.isMethodDeclaration(parent)) &&
        parent.getNameNode() === id &&
        Node.isObjectLiteralExpression(parent.getParent())) ||
      Node.isShorthandPropertyAssignment(parent) ||
      (Node.isBindingElement(parent) && (parent.getPropertyNameNode() ?? parent.getNameNode()) === id);
    if (isProperty) lines.add(id.getStartLineNumber());
  }
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!/^(vi|jest)\.spyOn$/.test(call.getExpression().getText())) continue;
    const method = call.getArguments()[1];
    if (method !== undefined && Node.isStringLiteral(method) && method.getLiteralValue() === name) {
      lines.add(method.getStartLineNumber());
    }
  }
  return [...lines].sort((a, b) => a - b);
}

export const commands = [
  defineCommand({
    name: 'mod rename-function',
    summary: 'Renombra una función y todos sus usos.',
    usage: 'mod rename-function --from <nombre> --to <nombre> [--target <conjunto>]',
    description:
      'Renombra la declaración (function o const del ámbito del módulo), sus llamadas y sus imports/exports con nombre en los archivos objetivo, pruebas incluidas. ' +
      'También sigue el nombre en "const { nombre } = await import(…)" y en las claves de vi.mock(…, () => ({ nombre: … })); ' +
      'si junto a un import dinámico o un mock queda algún uso que no sabe seguir, avisa con archivo y línea. ' +
      'Falla sin tocar nada si el nombre nuevo ya existe en alguno de esos archivos, sea en el módulo o como variable o parámetro local que taparía a la función. ' +
      'Solo alcanza a los archivos objetivo: si acotas con --filter, incluye también los archivos que usan la función. Idempotente.',
    options: {
      from: { type: 'string', description: 'Nombre actual de la función.', required: true, valueName: 'nombre' },
      to: { type: 'string', description: 'Nombre nuevo.', required: true, valueName: 'nombre' },
      target: targetOption('sources', CODE_TARGET_KINDS),
    },
    examples: [
      'mod rename-function --from jsonResponse --to json',
      `mod rename-function --from parse --to parseOrder --filter "order-*" --write`,
    ],
    writes: true,
    run(ctx) {
      const from = ctx.args.requireString('from');
      const to = ctx.args.requireString('to');
      assertIdentifier(from, 'función (--from)');
      assertIdentifier(to, 'función (--to)');
      if (from === to) throw new UsageError('--from y --to son iguales: no hay nada que renombrar.');

      const ws = ctx.workspace();
      const plan = ctx.plan();
      // Proyecto en memoria que NO resuelve imports: TypeScript renombra dentro
      // de cada archivo y el salto entre archivos lo decide este comando.
      const project = createTsProject({ inMemory: true, resolveImports: false });
      const originals = new Map<string, string>();
      const files = new Map<string, SourceFile>();
      for (const relPath of targetsFromContext(ctx, 'sources')) {
        const text = plan.read(relPath);
        if (text === undefined) continue;
        originals.set(relPath, text);
        files.set(relPath, project.createSourceFile(`/${relPath}`, text));
      }

      // Paso 1: quién declara la función y quién la exporta con ese nombre.
      const declaring = new Set<string>();
      const providers = new Set<string>();
      for (const [relPath, file] of files) {
        if (!originals.get(relPath)?.includes(from)) continue;
        if (declarationsOf(file, from).length === 0) continue;
        declaring.add(relPath);
        if (exportsByName(file, from)) providers.add(relPath);
      }

      if (declaring.size === 0) {
        ctx.out.warn(
          `Aviso: ninguna función "${from}" declarada en los ${files.size} archivos objetivo. ` +
            'Revisa el nombre, --target y --filter (la declaración tiene que estar entre los objetivos).',
        );
        return ctx.finish(plan);
      }

      // ¿Un import de `specifier` escrito en `relPath` llega a un módulo que ofrece la función?
      const units = discoverUnits(ws).filter((unit) => unit.packageName !== undefined);
      const reaches = (relPath: string, specifier: string): boolean => {
        if (specifier.startsWith('.')) {
          return relativeCandidates(relPath, specifier).some((candidate) => providers.has(candidate));
        }
        // Paquete del monorepo (@boiled/shared): vale si alguno de sus archivos la ofrece.
        const unit = units.find(
          (candidate) =>
            specifier === candidate.packageName || specifier.startsWith(`${candidate.packageName}/`),
        );
        if (unit === undefined) return false;
        return [...providers].some((provider) => provider.startsWith(`${unit.relDir}/`));
      };

      // Paso 2: los reexports convierten a otros archivos en proveedores. Se repite hasta que no haya novedades.
      for (let changed = true; changed; ) {
        changed = false;
        for (const [relPath, file] of files) {
          if (providers.has(relPath)) continue;
          const offers = file.getExportDeclarations().some((decl) => {
            const specifier = decl.getModuleSpecifierValue();
            if (specifier === undefined || !reaches(relPath, specifier)) return false;
            if (decl.isNamespaceExport()) return decl.getNamespaceExport() === undefined; // export * from
            return decl
              .getNamedExports()
              .some((spec) => spec.getName() === from && spec.getAliasNode() === undefined);
          });
          if (offers) {
            providers.add(relPath);
            changed = true;
          }
        }
      }

      // Paso 3a: se apunta qué hay que cambiar, sin tocar nada todavía.
      const edits: (() => void)[] = [];
      const collisions: string[] = [];
      // El nombre nuevo como palabra completa: "json" no cuenta dentro de "jsonResponse".
      const mentionsNewName = new RegExp(`(?<![\\w$])${to.replaceAll('$', '\\$')}(?![\\w$])`);
      // Archivos con import() dinámico o vi.mock() de un módulo que ofrece la función.
      const loadsByName = new Set<string>();
      for (const [relPath, file] of files) {
        let bindsNewName = declaring.has(relPath);
        // Nodos cuyas referencias renombra TypeScript: hay que comprobar que el nombre nuevo no esté tapado.
        const renamed: tsMorph.Node[] = declaring.has(relPath) ? declarationsOf(file, from) : [];

        for (const decl of file.getImportDeclarations()) {
          if (!reaches(relPath, decl.getModuleSpecifierValue())) continue;
          for (const spec of decl.getNamedImports()) {
            if (spec.getName() !== from) continue;
            const nameNode = spec.getNameNode();
            if (spec.getAliasNode() !== undefined) {
              // import { viejo as otro }: solo cambia el nombre importado.
              edits.push(() => nameNode.replaceWithText(to));
            } else if (Node.isIdentifier(nameNode)) {
              bindsNewName = true;
              renamed.push(nameNode);
              edits.push(() => nameNode.rename(to));
            }
          }
          // import * as shared from '…'  →  shared.viejo(…)
          const namespace = decl.getNamespaceImport()?.getText();
          if (namespace !== undefined) {
            for (const access of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
              if (access.getExpression().getText() === namespace && access.getName() === from) {
                const nameNode = access.getNameNode();
                edits.push(() => nameNode.replaceWithText(to));
              }
            }
          }
        }

        for (const decl of file.getExportDeclarations()) {
          const specifier = decl.getModuleSpecifierValue();
          if (specifier === undefined || !reaches(relPath, specifier)) continue;
          for (const spec of decl.getNamedExports()) {
            if (spec.getName() !== from) continue;
            const nameNode = spec.getNameNode();
            edits.push(() => nameNode.replaceWithText(to));
          }
        }

        if (declaring.has(relPath)) {
          edits.push(() => {
            // Tras el primer rename las demás declaraciones (sobrecargas) ya llevan el nombre nuevo.
            for (let guard = 0; guard < 10; guard += 1) {
              const decl = declarationsOf(file, from)[0];
              if (decl === undefined) break;
              decl.rename(to);
            }
          });
        }

        // import('módulo') / require('módulo') y vi.mock('módulo', factoría): el nombre va como propiedad.
        if (originals.get(relPath)?.includes(from) === true) {
          for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
            const callee = call.getExpression();
            const first = call.getArguments()[0];
            if (first === undefined || !Node.isStringLiteral(first) || !reaches(relPath, first.getLiteralValue())) continue;

            if (callee.getKind() === SyntaxKind.ImportKeyword || callee.getText() === 'require') {
              loadsByName.add(relPath);
              // Se sube por `await` y paréntesis: (await import('x')).
              let value: tsMorph.Node = call;
              for (let parent = value.getParent(); parent !== undefined; parent = value.getParent()) {
                if (!Node.isAwaitExpression(parent) && !Node.isParenthesizedExpression(parent)) break;
                value = parent;
              }
              const parent = value.getParent();
              if (Node.isVariableDeclaration(parent) && Node.isObjectBindingPattern(parent.getNameNode())) {
                // const { viejo, viejo: otro } = await import('x')
                for (const element of parent.getNameNode().getDescendantsOfKind(SyntaxKind.BindingElement)) {
                  if (element.getParent() !== parent.getNameNode() || element.getDotDotDotToken() !== undefined) continue;
                  const property = element.getPropertyNameNode();
                  if (property !== undefined) {
                    if (property.getText() === from) edits.push(() => property.replaceWithText(to));
                  } else if (element.getName() === from && element.getInitializer() === undefined) {
                    // La variable local conserva su nombre: { nuevo: viejo }.
                    edits.push(() => element.replaceWithText(`${to}: ${from}`));
                  }
                }
              } else if (Node.isPropertyAccessExpression(parent) && parent.getName() === from) {
                // (await import('x')).viejo
                const nameNode = parent.getNameNode();
                edits.push(() => nameNode.replaceWithText(to));
              }
            } else if (MOCK_CALL.test(callee.getText())) {
              loadsByName.add(relPath);
              for (const object of returnedObjects(call.getArguments()[1])) {
                for (const property of object.getProperties()) {
                  if (!Node.isPropertyAssignment(property) && !Node.isMethodDeclaration(property)) continue;
                  const key = property.getNameNode();
                  if (Node.isIdentifier(key) && key.getText() === from) {
                    edits.push(() => key.replaceWithText(to));
                  } else if (Node.isStringLiteral(key) && key.getLiteralValue() === from) {
                    edits.push(() => setLiteralValue(key, to));
                  }
                }
              }
            }
          }
        }

        if (bindsNewName && moduleScopeNames(file).has(to)) {
          collisions.push(relPath);
        } else if (mentionsNewName.test(originals.get(relPath) ?? '')) {
          // ¿Algún uso quedaría tapado por una variable o parámetro local con el nombre nuevo?
          const lines = new Set<number>();
          for (const node of renamed) {
            if (!Node.isReferenceFindable(node)) continue;
            for (const reference of node.findReferencesAsNodes()) {
              if (reference.getSourceFile() !== file) continue;
              const line = shadowLine(reference, to);
              if (line !== undefined) lines.add(line);
            }
          }
          for (const line of [...lines].sort((a, b) => a - b)) {
            collisions.push(`${relPath}:${line} (variable o parámetro local "${to}": taparía a la función)`);
          }
        }
      }

      if (collisions.length > 0) {
        const shown = collisions.slice(0, 10).map((relPath) => `  ${relPath}`);
        if (collisions.length > shown.length) shown.push(`  … y ${collisions.length - shown.length} más`);
        throw new UserError(
          `No se puede renombrar "${from}" a "${to}": "${to}" ya existe en el mismo ámbito en:\n${shown.join('\n')}`,
          { hint: 'Elige otro nombre o renombra antes el que ya existe. No se ha cambiado nada.' },
        );
      }

      // Paso 3b: se aplica en memoria y pasan al plan solo los archivos que cambiaron.
      for (const edit of edits) edit();
      for (const [relPath, file] of files) {
        const text = file.getFullText();
        if (text !== originals.get(relPath)) plan.modify(relPath, text);
      }

      // Lo que no se supo seguir (m.viejo tras un import dinámico, vi.spyOn(mod, 'viejo')…) se avisa.
      for (const relPath of loadsByName) {
        const file = files.get(relPath);
        if (file === undefined) continue;
        for (const line of propertyUses(file, from, (specifier) => reaches(relPath, specifier))) {
          ctx.out.warn(
            `Aviso: ${relPath}:${line}: queda "${from}" sin renombrar junto a un import dinámico o un mock de módulo. Revísalo a mano.`,
          );
        }
      }
      return ctx.finish(plan);
    },
  }),
];
