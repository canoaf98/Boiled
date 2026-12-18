// Codemods de imports: añadir, quitar y cambiar de módulo en muchos archivos a la vez.
import type { SourceFile } from 'ts-morph';
import {
  type CommandContext,
  defineCommand,
  assertIdentifier,
  targetOption,
  targetsFromContext,
  UsageError,
} from '../../core/index.ts';
import { openTsProject, tsMorph } from '../../core/project.ts';
import {
  assertModuleSpecifier,
  ensureDefaultImport,
  ensureNamedImport,
  ensureSideEffectImport,
  type EnsureResult,
  importsOf,
  isStillUsed,
  localNameOf,
  parseNamedSpecs,
  reexportsOf,
  removeImportDeclaration,
  removeNamedImport,
  setLiteralValue,
} from '../../core/imports.ts';

const { Node, SyntaxKind } = tsMorph;

/**
 * Esqueleto común: abre los archivos objetivo, aplica `edit` a cada uno y
 * cierra con el plan (dry-run o escritura). `edit` devuelve avisos; si hay
 * alguno, el archivo se deja exactamente como estaba.
 */
function editTargets(
  ctx: CommandContext,
  fallback: 'handlers' | 'sources',
  edit: (file: SourceFile) => string[],
): number {
  const plan = ctx.plan();
  const ts = openTsProject(plan, targetsFromContext(ctx, fallback));
  for (const file of ts.sourceFiles) {
    const before = file.getFullText();
    const problems = edit(file);
    if (problems.length === 0) continue;
    if (file.getFullText() !== before) file.replaceWithText(before);
    for (const problem of problems) ctx.out.warn(`Aviso: ${ts.relPath(file)}: ${problem}. Se omite.`);
  }
  ts.stage();
  return ctx.finish(plan);
}

function conflictsOf(results: readonly EnsureResult[]): string[] {
  return results.flatMap((result) => (result.status === 'conflict' ? [result.reason] : []));
}

/** Llamadas que cargan un módulo por su nombre: import('x'), require('x'), vi.mock('x')… */
function moduleCallLiterals(file: SourceFile, moduleName: string): tsMorph.StringLiteral[] {
  const found: tsMorph.StringLiteral[] = [];
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    const loadsModule =
      callee.getKind() === SyntaxKind.ImportKeyword ||
      callee.getText() === 'require' ||
      /^(vi|jest)\.(mock|doMock|unmock|doUnmock|importActual|importMock|requireActual|requireMock)$/.test(
        callee.getText(),
      );
    const first = call.getArguments()[0];
    if (loadsModule && first !== undefined && Node.isStringLiteral(first) && first.getLiteralValue() === moduleName) {
      found.push(first);
    }
  }
  return found;
}

export const commands = [
  defineCommand({
    name: 'mod add-import',
    summary: 'Añade un import a cada archivo objetivo.',
    usage: 'mod add-import --module <módulo> [--named <a,b>] [--default <nombre>] [--type-only] [--target <conjunto>]',
    description:
      'Si el archivo ya importa del módulo, completa ese import en lugar de duplicarlo. ' +
      '--named admite alias ("a as b" o "a:b"). Sin --named ni --default añade un import solo por efectos (import "módulo"). ' +
      'Si el nombre ya está ocupado en un archivo, ese archivo se omite con un aviso. Idempotente.',
    options: {
      module: { type: 'string', description: 'Módulo del que se importa, p. ej. @boiled/shared.', required: true, valueName: 'módulo' },
      named: { type: 'string', description: 'Nombres a importar entre llaves; separados por comas o repitiendo la opción.', multiple: true, valueName: 'nombres' },
      default: { type: 'string', description: 'Nombre del import por defecto.', valueName: 'nombre' },
      'type-only': { type: 'boolean', description: `Genera "import type".` },
      target: targetOption('handlers'),
    },
    examples: [
      'mod add-import --module @boiled/shared --named withLogging',
      'mod add-import --module aws-lambda --named Context --type-only --write',
      'mod add-import --module node:path --default path --filter "user-*" --write',
    ],
    writes: true,
    run(ctx) {
      const moduleName = ctx.args.requireString('module');
      assertModuleSpecifier(moduleName, 'module');
      const named = parseNamedSpecs(ctx.args.csv('named'));
      const defaultName = ctx.args.string('default');
      const typeOnly = ctx.args.flag('type-only');
      if (defaultName !== undefined) assertIdentifier(defaultName, 'import por defecto (--default)');
      if (typeOnly && named.length === 0 && defaultName === undefined) {
        throw new UsageError('--type-only necesita --named o --default.', 'Ejemplo: --named Context --type-only');
      }

      return editTargets(ctx, 'handlers', (file) => {
        const results: EnsureResult[] = [];
        // Primero el import por defecto: así los nombres se fusionan en la misma línea.
        if (defaultName !== undefined) results.push(ensureDefaultImport(file, moduleName, defaultName, typeOnly));
        for (const spec of named) results.push(ensureNamedImport(file, moduleName, spec, typeOnly));
        if (defaultName === undefined && named.length === 0) results.push(ensureSideEffectImport(file, moduleName));
        return conflictsOf(results);
      });
    },
  }),
  defineCommand({
    name: 'mod remove-import',
    summary: 'Quita un import (o algunos de sus nombres) de cada archivo objetivo.',
    usage: 'mod remove-import --module <módulo> [--named <a,b>] [--target <conjunto>]',
    description:
      'Sin --named quita el import completo del módulo. Con --named quita solo esos nombres y borra el import si se queda vacío. ' +
      'Avisa si un nombre quitado se sigue usando en el archivo (el cambio se hace igualmente). Idempotente.',
    options: {
      module: { type: 'string', description: 'Módulo cuyo import se quita.', required: true, valueName: 'módulo' },
      named: { type: 'string', description: 'Nombres a quitar; separados por comas o repitiendo la opción.', multiple: true, valueName: 'nombres' },
      target: targetOption('handlers'),
    },
    examples: [
      'mod remove-import --module lodash',
      'mod remove-import --module @boiled/shared --named errorResponse --write',
    ],
    writes: true,
    run(ctx) {
      const moduleName = ctx.args.requireString('module');
      assertModuleSpecifier(moduleName, 'module');
      const names = ctx.args.csv('named');
      for (const name of names) assertIdentifier(name, 'import (--named)');
      if (ctx.args.has('named') && names.length === 0) {
        throw new UsageError('--named está vacío.', 'Quita la opción para borrar el import completo.');
      }

      const plan = ctx.plan();
      const ts = openTsProject(plan, targetsFromContext(ctx, 'handlers'));
      for (const file of ts.sourceFiles) {
        const removed: string[] = [];
        // Borrar un import entero invalida los nodos guardados del archivo,
        // así que tras cada borrado se vuelve a preguntar qué queda.
        for (;;) {
          const decls = importsOf(file, moduleName);
          if (names.length === 0) {
            const decl = decls[0];
            if (decl === undefined) break;
            const def = decl.getDefaultImport();
            if (def !== undefined) removed.push(def.getText());
            const ns = decl.getNamespaceImport();
            if (ns !== undefined) removed.push(ns.getText());
            removed.push(...decl.getNamedImports().map(localNameOf));
            removeImportDeclaration(decl);
            continue;
          }
          // Se compara con el nombre importado y con su alias local.
          const spec = decls
            .flatMap((decl) => decl.getNamedImports())
            .find((item) => names.includes(item.getName()) || names.includes(localNameOf(item)));
          if (spec === undefined) break;
          removed.push(localNameOf(spec));
          removeNamedImport(spec);
        }
        const orphans = removed.filter((name) => isStillUsed(file, name));
        if (orphans.length > 0) {
          ctx.out.warn(
            `Aviso: ${ts.relPath(file)}: ${orphans.map((name) => `"${name}"`).join(', ')} se sigue usando sin su import.`,
          );
        }
      }
      ts.stage();
      return ctx.finish(plan);
    },
  }),
  defineCommand({
    name: 'mod replace-import',
    summary: 'Cambia el módulo del que se importa.',
    usage: 'mod replace-import --from <módulo> --to <módulo> [--named <a,b>] [--target <conjunto>]',
    description:
      'Reescribe el módulo de los imports y reexports que coinciden exactamente con --from, y también import("…"), require("…") y vi.mock("…"). ' +
      'Los símbolos no cambian. Con --named solo se mudan esos nombres al módulo nuevo; el resto se queda en el antiguo. Idempotente.',
    options: {
      from: { type: 'string', description: 'Módulo actual.', required: true, valueName: 'módulo' },
      to: { type: 'string', description: 'Módulo nuevo.', required: true, valueName: 'módulo' },
      named: { type: 'string', description: 'Solo muda estos nombres; separados por comas o repitiendo la opción.', multiple: true, valueName: 'nombres' },
      target: targetOption('sources'),
    },
    examples: [
      'mod replace-import --from @old/shared --to @boiled/shared',
      `mod replace-import --from ./utils.ts --to ./helpers.ts --filter "user-*" --write`,
      'mod replace-import --from @boiled/shared --to @boiled/http --named jsonResponse --write',
    ],
    writes: true,
    run(ctx) {
      const from = ctx.args.requireString('from');
      const to = ctx.args.requireString('to');
      assertModuleSpecifier(from, 'from');
      assertModuleSpecifier(to, 'to');
      const names = ctx.args.csv('named');
      for (const name of names) assertIdentifier(name, 'import (--named)');
      if (ctx.args.has('named') && names.length === 0) {
        throw new UsageError('--named está vacío.', 'Quita la opción para cambiar el import completo.');
      }
      if (from === to) throw new UsageError('--from y --to son el mismo módulo: no hay nada que cambiar.');

      return editTargets(ctx, 'sources', (file) => {
        if (names.length === 0) {
          for (const decl of [...importsOf(file, from), ...reexportsOf(file, from)]) {
            const literal = decl.getModuleSpecifier();
            if (literal !== undefined) setLiteralValue(literal, to);
          }
          for (const literal of moduleCallLiterals(file, from)) setLiteralValue(literal, to);
          return [];
        }

        // Con --named: cada nombre sale del import antiguo y entra (o se fusiona) en el nuevo.
        const results: EnsureResult[] = [];
        // Cada mudanza inserta texto y eso invalida los nodos: se vuelve a buscar en cada vuelta.
        const nextToMove = () =>
          importsOf(file, from)
            .flatMap((decl) => decl.getNamedImports())
            .find((spec) => names.includes(spec.getName()));
        for (let spec = nextToMove(); spec !== undefined; spec = nextToMove()) {
          const moved = { name: spec.getName(), alias: spec.getAliasNode()?.getText() };
          const typeOnly = spec.getImportDeclaration().isTypeOnly() || spec.isTypeOnly();
          removeNamedImport(spec);
          results.push(ensureNamedImport(file, to, moved, typeOnly));
        }
        return conflictsOf(results);
      });
    },
  }),
];
