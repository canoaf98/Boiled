// Utilidades para codemods que tocan imports (add-import, remove-import,
// replace-import, wrap-handler…). Como usa ts-morph, se importa directamente
// (`../../core/imports.ts`), igual que `core/project.ts`. Los codemods propios
// las reciben en `imports` (ver `CodemodApi`).
import type { ExportDeclaration, ImportDeclaration, SourceFile, StringLiteral } from 'ts-morph';
import { UsageError } from './errors.ts';
import { assertIdentifier } from './names.ts';
import { tsMorph } from './project.ts';

const { Node, SyntaxKind } = tsMorph;

/** Un nombre entre llaves: `foo` o `foo as bar`. */
export interface NamedSpec {
  name: string;
  alias: string | undefined;
}

/** Resultado de intentar añadir algo a un archivo. */
export type EnsureResult = { status: 'added' } | { status: 'exists' } | { status: 'conflict'; reason: string };

/**
 * Convierte los valores de `--named` en especificaciones.
 * Acepta `a`, `a as b` y también `a:b` (más cómodo en la terminal).
 */
export function parseNamedSpecs(values: readonly string[], option = 'named'): NamedSpec[] {
  const specs: NamedSpec[] = [];
  for (const value of values) {
    const match = /^(\S+?)(?:\s+as\s+|:)(\S+)$/.exec(value.trim());
    const name = match?.[1] ?? value.trim();
    const alias = match?.[2];
    assertIdentifier(name, `import (--${option})`);
    if (alias !== undefined) assertIdentifier(alias, `alias (--${option})`);
    const spec: NamedSpec = { name, alias: alias === name ? undefined : alias };
    if (!specs.some((other) => other.name === spec.name && other.alias === spec.alias)) specs.push(spec);
  }
  return specs;
}

/** Valida un especificador de módulo (`@boiled/shared`, `./utils.ts`…). */
export function assertModuleSpecifier(value: string, option: string): void {
  if (value.trim() === '' || value !== value.trim() || /['"`\\\s]/.test(value)) {
    throw new UsageError(
      `--${option} "${value}" no es un módulo válido.`,
      'Escribe el módulo tal cual aparece en el import, sin comillas ni espacios: @boiled/shared, ./utils.ts',
    );
  }
}

/** Los `import … from '<módulo>'` de un archivo (coincidencia exacta). */
export function importsOf(file: SourceFile, moduleName: string): ImportDeclaration[] {
  return file.getImportDeclarations().filter((decl) => decl.getModuleSpecifierValue() === moduleName);
}

/** Los `export … from '<módulo>'` de un archivo (coincidencia exacta). */
export function reexportsOf(file: SourceFile, moduleName: string): ExportDeclaration[] {
  return file.getExportDeclarations().filter((decl) => decl.getModuleSpecifierValue() === moduleName);
}

/** Nombre con el que un import con nombre se usa dentro del archivo. */
export function localNameOf(spec: tsMorph.ImportSpecifier): string {
  return spec.getAliasNode()?.getText() ?? spec.getName();
}

/** Añade a `names` lo que declara un nombre de variable o parámetro (también desestructurado). */
export function addBindingNames(node: tsMorph.Node, names: Set<string>): void {
  if (Node.isIdentifier(node)) {
    names.add(node.getText());
    return;
  }
  // Desestructuración: const { a, b: [c] } = …
  for (const element of node.getDescendantsOfKind(SyntaxKind.BindingElement)) {
    const name = element.getNameNode();
    if (Node.isIdentifier(name)) names.add(name.getText());
  }
}

/**
 * Nombres ya ocupados en el ámbito del módulo: imports, funciones, clases,
 * variables, tipos… Sirve para no crear dos cosas con el mismo nombre.
 */
export function moduleScopeNames(file: SourceFile): Set<string> {
  const names = new Set<string>();
  for (const decl of file.getImportDeclarations()) {
    const def = decl.getDefaultImport();
    if (def !== undefined) names.add(def.getText());
    const ns = decl.getNamespaceImport();
    if (ns !== undefined) names.add(ns.getText());
    for (const spec of decl.getNamedImports()) names.add(localNameOf(spec));
  }
  for (const statement of file.getStatements()) {
    if (Node.isVariableStatement(statement)) {
      for (const decl of statement.getDeclarations()) addBindingNames(decl.getNameNode(), names);
    } else if (
      Node.isFunctionDeclaration(statement) ||
      Node.isClassDeclaration(statement) ||
      Node.isInterfaceDeclaration(statement) ||
      Node.isTypeAliasDeclaration(statement) ||
      Node.isEnumDeclaration(statement) ||
      Node.isModuleDeclaration(statement)
    ) {
      const name = statement.getName();
      if (name !== undefined) names.add(name);
    }
  }
  return names;
}

/** Cambia el texto de un literal de cadena conservando sus comillas. */
export function setLiteralValue(literal: StringLiteral, value: string): void {
  const quote = literal.getText().startsWith('"') ? '"' : "'";
  literal.replaceWithText(`${quote}${value}${quote}`);
}

function specText(spec: NamedSpec): string {
  return spec.alias === undefined ? spec.name : `${spec.name} as ${spec.alias}`;
}

/**
 * Comentarios que valen para TODO el archivo y solo funcionan arriba del todo:
 * `// @ts-nocheck`, `/* eslint-disable *\/`, `/// <reference … />`, licencias…
 * (`eslint-disable-next-line` no cuenta: pertenece a la línea siguiente.)
 */
const FILE_PRAGMA =
  /@ts-(?:no)?check\b|eslint-(?:disable|enable|env)(?!-next-line|-line)|^\/\/\/\s*<|@(?:vitest|jest)-environment\b|@jsx\w*\b|@license\b|@preserve\b|^\/\*!|copyright/i;

const SHEBANG = /^#!.*(?:\r?\n|$)/;

/**
 * Dónde acaba la cabecera de comentarios de un archivo: tras el shebang y los
 * comentarios iniciales que son del archivo y no de la primera sentencia.
 * Un bloque de comentarios es "del archivo" si le sigue una línea en blanco o
 * si lleva un pragma como `// @ts-nocheck` (que debe seguir siendo lo primero).
 * El JSDoc pegado a la primera función se queda con ella.
 */
function headerEnd(text: string): number {
  // Un comentario que ocupa líneas enteras, con su salto de línea.
  const comment = /[ \t]*(\/\/.*|\/\*(?:(?!\*\/)[\s\S])*\*\/)[ \t]*(?:\r?\n|$)/y;
  const blank = /[ \t]*\r?\n/y;
  let position = SHEBANG.exec(text)?.[0].length ?? 0;
  let end = position;

  for (;;) {
    // Un bloque: comentarios seguidos, sin líneas en blanco entre ellos.
    let blockEnd = position;
    let pragmaEnd = -1;
    let afterPragma = false;
    for (;;) {
      comment.lastIndex = blockEnd;
      const match = comment.exec(text);
      if (match === null || match[0] === '') break;
      blockEnd += match[0].length;
      const body = match[1] ?? '';
      if (FILE_PRAGMA.test(body)) {
        pragmaEnd = blockEnd;
        afterPragma = true;
      } else if (afterPragma && body.startsWith('//')) {
        // Las líneas "//" que siguen al pragma suelen explicarlo: van con él.
        pragmaEnd = blockEnd;
      } else {
        afterPragma = false;
      }
    }
    if (blockEnd === position) return end;

    blank.lastIndex = blockEnd;
    const blankAfter = blank.exec(text);
    if (blockEnd < text.length && blankAfter === null) {
      // Bloque pegado al código: solo es cabecera hasta donde llegue el pragma.
      return pragmaEnd === -1 ? end : pragmaEnd;
    }
    end = blockEnd;
    position = blockEnd;
    for (let next = blankAfter; next !== null; next = blank.exec(text)) {
      position += next[0].length;
      blank.lastIndex = position;
    }
  }
}

/**
 * Dónde va el primer import de un archivo que no tiene ninguno: después del
 * shebang, de la cabecera de comentarios y de las directivas (`"use client"`,
 * `'use strict'`), que solo valen si son la primera sentencia del archivo.
 */
function topInsertPosition(file: SourceFile): number {
  const text = file.getFullText();
  let lastDirective: tsMorph.Node | undefined;
  for (const statement of file.getStatements()) {
    if (!Node.isExpressionStatement(statement) || !Node.isStringLiteral(statement.getExpression())) break;
    lastDirective = statement;
  }
  if (lastDirective === undefined) return headerEnd(text);
  // Tras la línea de la última directiva (con su comentario de final de línea, si lo tiene).
  const lineEnd = text.indexOf('\n', lastDirective.getEnd());
  return lineEnd === -1 ? text.length : lineEnd + 1;
}

/**
 * Añade un import nuevo debajo del último import (o arriba del todo si no hay).
 * Se inserta como texto para no reformatear nada más, copiando las comillas del archivo.
 * OJO: insertar texto invalida los nodos de ts-morph que se tuvieran guardados del archivo.
 */
function addImport(
  file: SourceFile,
  moduleName: string,
  structure: { defaultImport?: string; namedImports?: NamedSpec[]; isTypeOnly?: boolean },
): void {
  const existing = file.getImportDeclarations();
  const usesDouble =
    existing.length > 0 && existing.every((decl) => decl.getModuleSpecifier().getText().startsWith('"'));
  const quote = usesDouble ? '"' : "'";

  const bindings: string[] = [];
  if (structure.defaultImport !== undefined) bindings.push(structure.defaultImport);
  if (structure.namedImports !== undefined) bindings.push(`{ ${structure.namedImports.map(specText).join(', ')} }`);
  const keyword = structure.isTypeOnly === true ? 'import type' : 'import';
  const clause = bindings.length === 0 ? '' : ` ${bindings.join(', ')} from`;
  const line = `${keyword}${clause} ${quote}${moduleName}${quote};`;

  const last = existing.at(-1);
  if (last !== undefined) {
    file.insertText(last.getEnd(), `\n${line}`);
    return;
  }
  const text = file.getFullText();
  const position = topInsertPosition(file);
  const head = text.slice(0, position);
  const rest = text.slice(position);
  // Una línea en blanco separa el import de lo que tiene encima (salvo el shebang) y del código.
  const aboveIsShebang = head.replace(SHEBANG, '') === '';
  const before = `${head === '' || head.endsWith('\n') ? '' : '\n'}${aboveIsShebang || /\n[ \t]*\r?\n$/.test(head) ? '' : '\n'}`;
  const after = rest.trim() === '' || /^[ \t]*\r?\n/.test(rest) ? '' : '\n';
  file.insertText(position, `${before}${line}\n${after}`);
}

/**
 * Añade un nombre a las llaves de un import existente respetando su formato:
 * en una línea (`{ a, b }`) o un nombre por línea.
 */
function appendNamedImport(decl: ImportDeclaration, spec: NamedSpec): void {
  const file = decl.getSourceFile();
  const last = decl.getNamedImports().at(-1);
  const structure = spec.alias === undefined ? { name: spec.name } : { name: spec.name, alias: spec.alias };
  const braces = decl.getImportClause()?.getNamedBindings();
  if (last === undefined || braces === undefined || !/\n/.test(braces.getText())) {
    decl.addNamedImport(structure);
    return;
  }
  const text = file.getFullText();
  const lineStart = text.lastIndexOf('\n', last.getStart()) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart, last.getStart()))?.[0] ?? '';
  const afterLast = text.slice(last.getEnd(), braces.getEnd());
  const comma = /^\s*,/.exec(afterLast);
  if (comma === null) {
    file.insertText(last.getEnd(), `,\n${indent}${specText(spec)}`);
  } else {
    file.insertText(last.getEnd() + comma[0].length, `\n${indent}${specText(spec)},`);
  }
}

/** Añade `import '<módulo>'` (solo por sus efectos) si el archivo no importa ya del módulo. */
export function ensureSideEffectImport(file: SourceFile, moduleName: string): EnsureResult {
  if (importsOf(file, moduleName).length > 0) return { status: 'exists' };
  addImport(file, moduleName, {});
  return { status: 'added' };
}

/**
 * Borra un import entero quitando SOLO su línea. (El `remove()` de ts-morph
 * se lleva también la línea en blanco que separa los imports del código.)
 * OJO: invalida los nodos de ts-morph que se tuvieran guardados del archivo.
 */
export function removeImportDeclaration(decl: ImportDeclaration): void {
  const file = decl.getSourceFile();
  const text = file.getFullText();
  let start = decl.getStart();
  let end = decl.getEnd();
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  // Solo se borra la línea completa si el import está solo en ella.
  const aloneBefore = text.slice(lineStart, start).trim() === '';
  const after = /^[ \t]*(\r?\n|$)/.exec(text.slice(end));
  if (aloneBefore && after !== null) {
    start = lineStart;
    end += after[0].length;
  }
  // Se sustituye el texto entero: `removeText` no sabe borrar una sentencia completa.
  file.replaceWithText(text.slice(0, start) + text.slice(end));
}

/**
 * ¿Se sigue usando `name` en el archivo fuera de los imports? Solo cuentan
 * las referencias de verdad: `event.path`, `{ path: 1 }` o un parámetro
 * llamado `path` no usan el import `path`.
 */
export function isStillUsed(file: SourceFile, name: string): boolean {
  return file.getDescendantsOfKind(SyntaxKind.Identifier).some((id) => {
    if (id.getText() !== name) return false;
    if (id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined) return false;
    const parent = id.getParent();
    // Lado derecho de `a.name` o `A.name` (tipos): es una propiedad, no una referencia.
    if (Node.isPropertyAccessExpression(parent)) return parent.getNameNode() !== id;
    if (Node.isQualifiedName(parent)) return parent.getRight() !== id;
    // `{ viejo: nuevo }` al desestructurar: `viejo` es la clave.
    if (Node.isBindingElement(parent)) return parent.getPropertyNameNode() !== id && parent.getNameNode() !== id;
    // Claves y nombres de cosas que se DECLARAN aquí (propiedades, parámetros, variables…).
    if (
      Node.isPropertyAssignment(parent) ||
      Node.isPropertySignature(parent) ||
      Node.isPropertyDeclaration(parent) ||
      Node.isMethodDeclaration(parent) ||
      Node.isMethodSignature(parent) ||
      Node.isEnumMember(parent) ||
      Node.isJsxAttribute(parent) ||
      Node.isParameterDeclaration(parent) ||
      Node.isVariableDeclaration(parent) ||
      Node.isFunctionDeclaration(parent) ||
      Node.isClassDeclaration(parent) ||
      Node.isInterfaceDeclaration(parent) ||
      Node.isTypeAliasDeclaration(parent)
    ) {
      return parent.getNameNode() !== id;
    }
    return true;
  });
}

/** Quita un nombre de un import y borra el import entero si se queda vacío. */
export function removeNamedImport(spec: tsMorph.ImportSpecifier): void {
  const decl = spec.getImportDeclaration();
  if (
    decl.getNamedImports().length === 1 &&
    decl.getDefaultImport() === undefined &&
    decl.getNamespaceImport() === undefined
  ) {
    removeImportDeclaration(decl);
    return;
  }
  spec.remove();
}

/**
 * Garantiza `import { nombre } from '<módulo>'`. Si el archivo ya importa del
 * módulo, completa ese import en vez de duplicarlo. No cambia nada si ya está.
 */
export function ensureNamedImport(
  file: SourceFile,
  moduleName: string,
  spec: NamedSpec,
  typeOnly = false,
): EnsureResult {
  const local = spec.alias ?? spec.name;

  for (const decl of importsOf(file, moduleName)) {
    for (const existing of decl.getNamedImports()) {
      if (existing.getName() !== spec.name || localNameOf(existing) !== local) continue;
      const existingIsType = decl.isTypeOnly() || existing.isTypeOnly();
      // Un import de valor también sirve como tipo; al revés no.
      if (typeOnly || !existingIsType) return { status: 'exists' };
      if (existing.isTypeOnly()) {
        existing.setIsTypeOnly(false);
      } else if (decl.getNamedImports().length === 1) {
        decl.setIsTypeOnly(false);
      } else {
        // Sale del "import type" compartido y se añade abajo como valor.
        existing.remove();
        addNamed(file, moduleName, spec, false);
      }
      return { status: 'added' };
    }
  }

  if (moduleScopeNames(file).has(local)) {
    return { status: 'conflict', reason: `el nombre "${local}" ya existe en el archivo` };
  }
  addNamed(file, moduleName, spec, typeOnly);
  return { status: 'added' };
}

function addNamed(file: SourceFile, moduleName: string, spec: NamedSpec, typeOnly: boolean): void {
  const target = importsOf(file, moduleName).find(
    (decl) =>
      decl.isTypeOnly() === typeOnly &&
      decl.getNamespaceImport() === undefined &&
      // "import type X, { Y }" no es TypeScript válido.
      !(typeOnly && decl.getDefaultImport() !== undefined) &&
      // Un import solo por efectos (import 'x') se deja como está.
      decl.getImportClause() !== undefined,
  );
  if (target === undefined) {
    addImport(file, moduleName, { namedImports: [spec], isTypeOnly: typeOnly });
    return;
  }
  appendNamedImport(target, spec);
}

/** Garantiza `import Nombre from '<módulo>'`. */
export function ensureDefaultImport(
  file: SourceFile,
  moduleName: string,
  name: string,
  typeOnly = false,
): EnsureResult {
  const decls = importsOf(file, moduleName);
  for (const decl of decls) {
    const current = decl.getDefaultImport()?.getText();
    if (current === undefined) continue;
    if (current !== name) {
      // Dos imports por defecto del mismo módulo con nombres distintos casi nunca es lo que se quiere.
      if (decl.isTypeOnly() === typeOnly) {
        return { status: 'conflict', reason: `ya importa por defecto "${current}" de "${moduleName}"` };
      }
      continue;
    }
    if (typeOnly || !decl.isTypeOnly()) return { status: 'exists' };
    decl.setIsTypeOnly(false);
    return { status: 'added' };
  }

  if (moduleScopeNames(file).has(name)) {
    return { status: 'conflict', reason: `el nombre "${name}" ya existe en el archivo` };
  }
  const target = typeOnly
    ? undefined
    : decls.find(
        (decl) => !decl.isTypeOnly() && decl.getDefaultImport() === undefined && decl.getImportClause() !== undefined,
      );
  if (target === undefined) {
    addImport(file, moduleName, { defaultImport: name, isTypeOnly: typeOnly });
  } else {
    target.setDefaultImport(name);
  }
  return { status: 'added' };
}
