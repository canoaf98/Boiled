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
  defineCommand,
  discoverUnits,
  targetOption,
  targetsFromContext,
  UsageError,
  UserError,
} from '../../core/index.ts';
import { moduleScopeNames } from '../../core/imports.ts';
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

export const commands = [
  defineCommand({
    name: 'mod rename-function',
    summary: 'Renombra una función y todos sus usos.',
    usage: 'mod rename-function --from <nombre> --to <nombre> [--target <conjunto>]',
    description:
      'Renombra la declaración (function o const del ámbito del módulo), sus llamadas y sus imports/exports con nombre en los archivos objetivo, pruebas incluidas. ' +
      'Falla sin tocar nada si el nombre nuevo ya existe en alguno de esos archivos. ' +
      'Solo alcanza a los archivos objetivo: si acotas con --filter, incluye también los archivos que usan la función. Idempotente.',
    options: {
      from: { type: 'string', description: 'Nombre actual de la función.', required: true, valueName: 'nombre' },
      to: { type: 'string', description: 'Nombre nuevo.', required: true, valueName: 'nombre' },
      target: targetOption('sources'),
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
      for (const [relPath, file] of files) {
        let bindsNewName = declaring.has(relPath);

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

        if (bindsNewName && moduleScopeNames(file).has(to)) collisions.push(relPath);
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
      return ctx.finish(plan);
    },
  }),
];
