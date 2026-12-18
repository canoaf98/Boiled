// La parte "con estructura" del motor de réplicas: lo que se hace mirando el
// árbol de TypeScript en vez del texto. Importa ts-morph (pesado), así que
// este módulo NO se reexporta desde core/index.ts.
//
// Solo se usa para lo que es seguro por construcción:
//  - imports (añadir o quitar un nombre sin duplicar ni romper el formato);
//  - insertar sentencias completas en una posición con nombre (al principio
//    o al final de una función, antes de su return final, tras los imports),
//    comprobando antes que los nombres que usan existen en el destino y que
//    los que declaran no existen ya en ese ámbito.
import type { Node as TsNode, Project, SourceFile } from 'ts-morph';
import {
  addBindingNames,
  ensureDefaultImport,
  ensureNamedImport,
  ensureSideEffectImport,
  importsOf,
  isStillUsed,
  localNameOf,
  moduleScopeNames,
  removeImportDeclaration,
  removeNamedImport,
} from '../imports.ts';
import { createTsProject, tsMorph } from '../project.ts';
import {
  compactLines,
  compileBlock,
  dedent,
  detectIndentUnit,
  findBlock,
  hasText,
  isBlank,
  leadingSpace,
  reindent,
} from './lines.ts';
import type { ImportStep, InsertStep, ReplicaPosition } from './types.ts';

const { Node, SyntaxKind } = tsMorph;

/** ¿Es un archivo que ts-morph sabe leer? Solo en ellos hay pasos con estructura. */
export function isCodeFile(relPath: string): boolean {
  return /\.(ts|tsx|mts|cts)$/.test(relPath) && !relPath.endsWith('.d.ts');
}

let shared: Project | undefined;

/**
 * Analiza un texto (con `\n`) como TypeScript, en memoria. `slot` permite
 * tener varios archivos abiertos a la vez: analizar otro texto en el mismo
 * `slot` invalida el anterior.
 */
export function parseSource(text: string, relPath: string, slot = 'target'): SourceFile {
  shared ??= createTsProject({ inMemory: true, resolveImports: false });
  const extension = /\.(tsx|jsx)$/.test(relPath) ? 'tsx' : 'ts';
  return shared.createSourceFile(`/__replica__/${slot}.${extension}`, text, { overwrite: true });
}

/** Errores de sintaxis de un texto. Sirve de red: un resultado con más errores que el original no se escribe. */
export function syntaxErrorCount(text: string, relPath: string): number {
  const result = tsMorph.ts.transpileModule(text, {
    fileName: /\.(tsx|jsx)$/.test(relPath) ? 'file.tsx' : 'file.ts',
    reportDiagnostics: true,
    compilerOptions: {
      jsx: tsMorph.ts.JsxEmit.Preserve,
      target: tsMorph.ts.ScriptTarget.ESNext,
      module: tsMorph.ts.ModuleKind.ESNext,
    },
  });
  return (result.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === tsMorph.ts.DiagnosticCategory.Error,
  ).length;
}

function lineOf(file: SourceFile, pos: number): number {
  return file.getLineAndColumnAtPos(pos).line - 1;
}

// ───────────────────────────── Imports ─────────────────────────────

interface ParsedNamed {
  name: string;
  alias: string | undefined;
  typeOnly: boolean;
}

/** `'a'`, `'a as b'`, `'type A'` → sus partes. `undefined` si no tiene esa forma. */
export function parseNamedImport(text: string): ParsedNamed | undefined {
  const match = /^(type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(text.trim());
  if (match === null) return undefined;
  const name = match[2] ?? '';
  const alias = match[3] === name ? undefined : match[3];
  return { name, alias, typeOnly: match[1] !== undefined };
}

type ImportOutcome = { status: 'applied'; text: string } | { status: 'done' } | { status: 'skip'; reason: string };

/** Aplica un paso `import` al texto de un archivo. */
export function applyImportStep(text: string, relPath: string, step: ImportStep): ImportOutcome {
  const file = parseSource(text, relPath);
  const named: ParsedNamed[] = [];
  for (const item of step.named ?? []) {
    const parsed = parseNamedImport(item);
    if (parsed === undefined) {
      return { status: 'skip', reason: `el import "${item}" no se entiende (formas válidas: 'a', 'a as b', 'type A')` };
    }
    named.push(parsed);
  }

  if (step.remove === true) {
    for (const spec of named) {
      const local = spec.alias ?? spec.name;
      const found = importsOf(file, step.module)
        .flatMap((decl) => decl.getNamedImports())
        .find((candidate) => candidate.getName() === spec.name && localNameOf(candidate) === local);
      if (found === undefined) continue; // Nada que quitar.
      if (isStillUsed(file, local)) return { status: 'skip', reason: `«${local}» se sigue usando: no se quita su import` };
      removeNamedImport(found);
    }
    if (step.default !== undefined) {
      const wanted = step.default;
      const decl = importsOf(file, step.module).find((candidate) => candidate.getDefaultImport()?.getText() === wanted);
      if (decl !== undefined) {
        if (isStillUsed(file, wanted)) return { status: 'skip', reason: `«${wanted}» se sigue usando: no se quita su import` };
        if (decl.getNamedImports().length === 0 && decl.getNamespaceImport() === undefined) removeImportDeclaration(decl);
        else decl.removeDefaultImport();
      }
    }
    if (named.length === 0 && step.default === undefined) {
      const decl = importsOf(file, step.module).find((candidate) => candidate.getImportClause() === undefined);
      if (decl !== undefined) removeImportDeclaration(decl);
    }
  } else {
    for (const spec of named) {
      const result = ensureNamedImport(
        file,
        step.module,
        { name: spec.name, alias: spec.alias },
        spec.typeOnly || step.typeOnly === true,
      );
      if (result.status === 'conflict') {
        return {
          status: 'skip',
          reason: `no se puede importar «${spec.alias ?? spec.name}» de "${step.module}": ${result.reason}`,
        };
      }
    }
    if (step.default !== undefined) {
      const result = ensureDefaultImport(file, step.module, step.default, step.typeOnly === true);
      if (result.status === 'conflict') {
        return { status: 'skip', reason: `no se puede importar «${step.default}» de "${step.module}": ${result.reason}` };
      }
    }
    if (named.length === 0 && step.default === undefined) ensureSideEffectImport(file, step.module);
  }
  const next = file.getFullText();
  return next === text ? { status: 'done' } : { status: 'applied', text: next };
}

/** Los imports de un archivo como conjunto de fichas comparables, y las líneas que ocupan. */
export interface ImportSummary {
  /** `módulo␀clase␀detalle␀nombre local`: una ficha por cosa importada. */
  entries: Set<string>;
  /** Líneas (inclusive) de cada declaración de import. */
  ranges: [start: number, end: number][];
}

const SEP = '\u0000';

export function summarizeImports(file: SourceFile): ImportSummary {
  const entries = new Set<string>();
  const ranges: [number, number][] = [];
  for (const decl of file.getImportDeclarations()) {
    const moduleName = decl.getModuleSpecifierValue();
    const type = decl.isTypeOnly();
    ranges.push([lineOf(file, decl.getStart()), lineOf(file, decl.getEnd())]);
    const def = decl.getDefaultImport();
    if (def !== undefined) entries.add([moduleName, 'default', type ? 'type' : '', def.getText()].join(SEP));
    const ns = decl.getNamespaceImport();
    if (ns !== undefined) entries.add([moduleName, 'namespace', type ? 'type' : '', ns.getText()].join(SEP));
    for (const spec of decl.getNamedImports()) {
      const alias = spec.getAliasNode()?.getText();
      const text = `${type || spec.isTypeOnly() ? 'type ' : ''}${spec.getName()}${alias === undefined ? '' : ` as ${alias}`}`;
      entries.add([moduleName, 'named', text, localNameOf(spec)].join(SEP));
    }
    if (decl.getImportClause() === undefined) entries.add([moduleName, 'side', '', ''].join(SEP));
  }
  return { entries, ranges };
}

/**
 * Pasos `import` que llevan de los imports de `before` a los de `after`:
 * las altas por un lado y las bajas por otro. `undefined` si el cambio no se
 * puede expresar así (imports `* as x`, un nombre que cambia de módulo o de
 * "type"…): entonces se trata como texto.
 */
export function diffImports(
  before: ImportSummary,
  after: ImportSummary,
): { add: ImportStep[]; remove: ImportStep[] } | undefined {
  const added = [...after.entries].filter((entry) => !before.entries.has(entry));
  const removed = [...before.entries].filter((entry) => !after.entries.has(entry));
  const localOf = (entry: string): string => entry.split(SEP)[3] ?? '';
  const kindOf = (entry: string): string => entry.split(SEP)[1] ?? '';
  if ([...added, ...removed].some((entry) => kindOf(entry) === 'namespace')) return undefined;
  const removedLocals = new Set(removed.filter((entry) => kindOf(entry) !== 'side').map(localOf));
  if (added.some((entry) => kindOf(entry) !== 'side' && removedLocals.has(localOf(entry)))) return undefined;

  const build = (entries: readonly string[], remove: boolean): ImportStep[] => {
    const steps = new Map<string, ImportStep>();
    for (const entry of entries) {
      const [moduleName = '', kind = '', detail = '', local = ''] = entry.split(SEP);
      // Un import por defecto "type" va en su propio paso (lleva typeOnly).
      const key = kind === 'default' && detail === 'type' ? `${moduleName}${SEP}type` : moduleName;
      const step = steps.get(key) ?? { kind: 'import', module: moduleName };
      if (kind === 'named') step.named = [...(step.named ?? []), detail];
      if (kind === 'default') {
        step.default = local;
        if (detail === 'type') step.typeOnly = true;
      }
      if (remove) step.remove = true;
      steps.set(key, step);
    }
    return [...steps.values()];
  };
  return { add: build(added, false), remove: build(removed, true) };
}

// ───────────────────────────── Ámbitos ─────────────────────────────

type FunctionLike = tsMorph.ArrowFunction | tsMorph.FunctionExpression | tsMorph.FunctionDeclaration;

/** La función que hay "dentro" de una expresión: ella misma, o la única que recibe un envoltorio como `withLogging(async () => {})`. */
function functionOf(node: TsNode | undefined): FunctionLike | undefined {
  let current = node;
  for (;;) {
    if (current === undefined) return undefined;
    if (
      Node.isParenthesizedExpression(current) ||
      Node.isAsExpression(current) ||
      Node.isSatisfiesExpression(current) ||
      Node.isNonNullExpression(current)
    ) {
      current = current.getExpression();
      continue;
    }
    if (Node.isArrowFunction(current) || Node.isFunctionExpression(current)) return current;
    if (Node.isCallExpression(current)) {
      const functions = current
        .getArguments()
        .map((argument) => functionOf(argument))
        .filter((fn) => fn !== undefined);
      return functions.length === 1 ? functions[0] : undefined;
    }
    return undefined;
  }
}

/** Un sitio con nombre donde insertar: el cuerpo de una función, de una interfaz o de un `describe`. */
export interface Scope {
  /** Cómo se escribe en `in`. */
  label: string;
  kind: 'function' | 'members';
  /** Línea de la llave que abre y de la que cierra (base 0). */
  openLine: number;
  closeLine: number;
  /** Texto que queda en la línea de apertura tras la llave / en la de cierre antes de la llave. */
  afterOpen: string;
  beforeClose: string;
  /** Sentencias (o miembros) directos. */
  statements: TsNode[];
  /** La función, para saber sus parámetros. */
  fn: FunctionLike | undefined;
}

function scopeFromBraces(
  file: SourceFile,
  label: string,
  kind: Scope['kind'],
  open: number,
  close: number,
  statements: TsNode[],
  fn: FunctionLike | undefined,
): Scope {
  const text = file.getFullText();
  const openLineEnd = text.indexOf('\n', open);
  const closeLineStart = text.lastIndexOf('\n', close) + 1;
  return {
    label,
    kind,
    openLine: lineOf(file, open),
    closeLine: lineOf(file, close),
    afterOpen: text.slice(open + 1, openLineEnd === -1 ? text.length : openLineEnd),
    beforeClose: text.slice(closeLineStart, close),
    statements,
    fn,
  };
}

function functionScope(file: SourceFile, label: string, fn: FunctionLike): Scope | string {
  const body = fn.getBody();
  if (body === undefined || !Node.isBlock(body)) return `«${label}» no tiene un cuerpo entre llaves`;
  return scopeFromBraces(file, label, 'function', body.getStart(), body.getEnd() - 1, body.getStatements(), fn);
}

function membersScope(file: SourceFile, label: string, node: TsNode, members: TsNode[]): Scope | string {
  const open = node.getFirstChildByKind(SyntaxKind.OpenBraceToken);
  const close = node.getLastChildByKind(SyntaxKind.CloseBraceToken);
  if (open === undefined || close === undefined) return `«${label}» no tiene llaves`;
  return scopeFromBraces(file, label, 'members', open.getStart(), close.getStart(), members, undefined);
}

function describeTitle(call: tsMorph.CallExpression): string | undefined {
  const first = call.getArguments()[0];
  return first !== undefined && (Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first))
    ? first.getLiteralText()
    : undefined;
}

function describeCalls(file: SourceFile): tsMorph.CallExpression[] {
  const calls: tsMorph.CallExpression[] = [];
  for (const statement of file.getStatements()) {
    if (!Node.isExpressionStatement(statement)) continue;
    const call = statement.getExpression();
    if (Node.isCallExpression(call) && /^describe(\.(only|skip))?$/.test(call.getExpression().getText())) {
      calls.push(call);
    }
  }
  return calls;
}

/** Todos los ámbitos con nombre del nivel superior de un archivo (los que no tienen cuerpo válido se omiten). */
export function listScopes(file: SourceFile): Scope[] {
  const scopes: (Scope | string)[] = [];
  for (const statement of file.getStatements()) {
    if (Node.isFunctionDeclaration(statement)) {
      const name = statement.getName();
      if (name !== undefined && statement.hasBody()) scopes.push(functionScope(file, name, statement));
    } else if (Node.isVariableStatement(statement)) {
      for (const decl of statement.getDeclarations()) {
        const fn = functionOf(decl.getInitializer());
        if (fn !== undefined && Node.isIdentifier(decl.getNameNode())) {
          scopes.push(functionScope(file, decl.getName(), fn));
        }
      }
    } else if (Node.isInterfaceDeclaration(statement)) {
      scopes.push(membersScope(file, statement.getName(), statement, statement.getMembers()));
    } else if (Node.isTypeAliasDeclaration(statement)) {
      const type = statement.getTypeNode();
      if (type !== undefined && Node.isTypeLiteral(type)) {
        scopes.push(membersScope(file, statement.getName(), type, type.getMembers()));
      }
    }
  }
  const describes = describeCalls(file);
  for (const call of describes) {
    const fn = functionOf(call.getArguments().at(-1));
    const title = describeTitle(call);
    if (fn === undefined) continue;
    const label = describes.length === 1 || title === undefined ? 'describe' : `describe:${title}`;
    scopes.push(functionScope(file, label, fn));
  }
  return scopes.filter((scope): scope is Scope => typeof scope !== 'string');
}

/** Busca el ámbito `spec` en un archivo. Devuelve el motivo (texto) si no hay exactamente uno utilizable. */
export function findScope(file: SourceFile, spec: string): Scope | string {
  const found: (Scope | string)[] = [];
  if (spec === 'describe' || spec.startsWith('describe:')) {
    const title = spec === 'describe' ? undefined : spec.slice('describe:'.length);
    for (const call of describeCalls(file)) {
      if (title !== undefined && describeTitle(call) !== title) continue;
      const fn = functionOf(call.getArguments().at(-1));
      found.push(fn === undefined ? `«${spec}» no recibe una función` : functionScope(file, spec, fn));
    }
  } else {
    for (const statement of file.getStatements()) {
      if (Node.isFunctionDeclaration(statement) && statement.getName() === spec && statement.hasBody()) {
        found.push(functionScope(file, spec, statement));
      } else if (Node.isVariableStatement(statement)) {
        for (const decl of statement.getDeclarations()) {
          if (decl.getName() !== spec) continue;
          const fn = functionOf(decl.getInitializer());
          found.push(fn === undefined ? `«${spec}» no es una función` : functionScope(file, spec, fn));
        }
      } else if (Node.isInterfaceDeclaration(statement) && statement.getName() === spec) {
        found.push(membersScope(file, spec, statement, statement.getMembers()));
      } else if (Node.isTypeAliasDeclaration(statement) && statement.getName() === spec) {
        const type = statement.getTypeNode();
        found.push(
          type !== undefined && Node.isTypeLiteral(type)
            ? membersScope(file, spec, type, type.getMembers())
            : `el tipo «${spec}» no es un objeto con llaves`,
        );
      }
    }
  }
  if (found.length === 0) return `no existe «${spec}» en el archivo`;
  if (found.length > 1) return `ancla ambigua: hay ${found.length} «${spec}» en el archivo`;
  return found[0] ?? `no existe «${spec}» en el archivo`;
}

/** Nombres que declara una sentencia directa (variables, funciones, clases, tipos). */
function declaredBy(statement: TsNode, names: Set<string>): void {
  if (Node.isVariableStatement(statement)) {
    for (const decl of statement.getDeclarations()) addBindingNames(decl.getNameNode(), names);
  } else if (
    Node.isFunctionDeclaration(statement) ||
    Node.isClassDeclaration(statement) ||
    Node.isInterfaceDeclaration(statement) ||
    Node.isTypeAliasDeclaration(statement) ||
    Node.isEnumDeclaration(statement)
  ) {
    const name = statement.getName();
    if (name !== undefined) names.add(name);
  }
}

/** Nombre de un miembro de interfaz o de tipo: `requestId?: string;` → `requestId`. */
function memberName(member: TsNode): string | undefined {
  return Node.isPropertySignature(member) || Node.isMethodSignature(member) ? member.getName() : undefined;
}

/**
 * Nombres que las líneas nuevas DECLARAN y que en el destino ya están
 * declarados en ese mismo ámbito: insertarlas dejaría dos declaraciones con
 * el mismo nombre (TS2451, TS2300) y el archivo sin compilar. Se calcula con
 * las líneas tal y como van a quedar (con el nombre del destino ya puesto),
 * así que vale también si alguien retoca "put" en el script.
 */
function redeclared(file: SourceFile, scope: Scope | undefined, put: readonly string[], relPath: string): string[] {
  const taken = new Set<string>();
  const own = new Set<string>();
  if (scope?.kind === 'members') {
    for (const member of scope.statements) {
      const name = memberName(member);
      if (name !== undefined) taken.add(name);
    }
    const wrapped = parseSource(`interface __Put__ {\n${put.join('\n')}\n}`, relPath, 'put');
    // Dos firmas de método con el mismo nombre son sobrecargas válidas; una propiedad repetida, no.
    const targetMethods = new Set(scope.statements.filter((member) => Node.isMethodSignature(member)).map(memberName));
    for (const member of wrapped.getInterfaces()[0]?.getMembers() ?? []) {
      const name = memberName(member);
      if (name === undefined) continue;
      if (Node.isMethodSignature(member) && targetMethods.has(name)) continue;
      own.add(name);
    }
  } else {
    if (scope === undefined) {
      for (const name of moduleScopeNames(file)) taken.add(name);
    } else {
      for (const parameter of scope.fn?.getParameters() ?? []) addBindingNames(parameter.getNameNode(), taken);
      for (const statement of scope.statements) declaredBy(statement, taken);
    }
    for (const statement of parseSource(put.join('\n'), relPath, 'put').getStatements()) declaredBy(statement, own);
  }
  return [...own].filter((name) => taken.has(name));
}

/** Nombres disponibles justo antes de la sentencia nº `index` de un ámbito (o del archivo). */
function namesInScope(file: SourceFile, scope: Scope | undefined, index: number): Set<string> {
  const names = moduleScopeNames(file);
  if (scope === undefined) return names;
  for (const parameter of scope.fn?.getParameters() ?? []) addBindingNames(parameter.getNameNode(), names);
  scope.statements.slice(0, index).forEach((statement) => declaredBy(statement, names));
  return names;
}

const POSITION_LABEL: Readonly<Record<ReplicaPosition, string>> = {
  start: 'al principio',
  end: 'al final',
  'before-return': 'antes del return final',
  'after-imports': 'tras los imports',
};

interface Spot {
  /** Línea ANTES de la cual se inserta (base 0). */
  line: number;
  /** Nº de sentencia: dos posiciones son "el mismo sitio" si coincide. */
  index: number;
}

function spotInFile(file: SourceFile, lines: readonly string[], at: ReplicaPosition): Spot | string {
  const statements = file.getStatements();
  switch (at) {
    case 'start':
      return { line: (lines[0] ?? '').startsWith('#!') ? 1 : 0, index: 0 };
    case 'end':
      return { line: lines.length, index: statements.length };
    case 'after-imports': {
      const last = file.getImportDeclarations().at(-1);
      if (last === undefined) return 'el archivo no tiene imports';
      return { line: lineOf(file, last.getEnd()) + 1, index: statements.indexOf(last) + 1 };
    }
    case 'before-return':
      return '"before-return" necesita un ámbito ("in")';
  }
}

function spotInScope(file: SourceFile, scope: Scope, at: ReplicaPosition): Spot | string {
  const name = `«${scope.label}»`;
  if (scope.openLine === scope.closeLine) return `el cuerpo de ${name} está en una sola línea`;
  switch (at) {
    case 'start': {
      const rest = scope.afterOpen.trim();
      if (rest !== '' && !rest.startsWith('//')) return `en ${name} hay código en la misma línea que la llave que abre`;
      return { line: scope.openLine + 1, index: 0 };
    }
    case 'end':
      if (scope.beforeClose.trim() !== '') return `en ${name} hay código en la misma línea que la llave que cierra`;
      return { line: scope.closeLine, index: scope.statements.length };
    case 'before-return': {
      const last = scope.statements.at(-1);
      if (scope.kind !== 'function' || last === undefined || !Node.isReturnStatement(last)) {
        return `${name} no termina en un return`;
      }
      const start = last.getStart();
      const text = file.getFullText();
      if (text.slice(text.lastIndexOf('\n', start - 1) + 1, start).trim() !== '') {
        return `en ${name} el return final no empieza su línea`;
      }
      return { line: lineOf(file, start), index: scope.statements.length - 1 };
    }
    case 'after-imports':
      return '"after-imports" solo vale sin ámbito ("in")';
  }
}

type InsertOutcome = { status: 'applied'; lines: string[] } | { status: 'done' } | { status: 'skip'; reason: string };

function trimBlank(lines: readonly string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && isBlank(lines[start] ?? '')) start += 1;
  while (end > start && isBlank(lines[end - 1] ?? '')) end -= 1;
  return lines.slice(start, end);
}

/** Aplica una inserción "por estructura" (`in` + `at`) a las líneas de un archivo. */
export function applyScopedInsert(
  lines: readonly string[],
  relPath: string,
  step: InsertStep,
  exampleUnit: string,
): InsertOutcome {
  const positions = step.at === undefined ? [] : Array.isArray(step.at) ? step.at : [step.at];
  if (positions.length === 0) return { status: 'skip', reason: 'el paso de inserción no dice dónde ("at")' };
  if (!isCodeFile(relPath)) return { status: 'skip', reason: 'las posiciones con "at" solo valen en archivos TypeScript' };
  const file = parseSource(lines.join('\n'), relPath);

  let scope: Scope | undefined;
  if (step.in !== undefined) {
    const found = findScope(file, step.in);
    if (typeof found === 'string') return { status: 'skip', reason: found };
    scope = found;
  }

  // ¿Ya está? Las líneas nuevas aparecen seguidas dentro del ámbito.
  const compact = compactLines(lines);
  const put = compileBlock(step.put);
  if (put.length === 0 || !step.put.some(hasText)) {
    return { status: 'skip', reason: 'el paso no tiene líneas reconocibles que insertar ("put")' };
  }
  const inside = (pos: number): boolean => {
    if (scope === undefined) return true;
    const first = compact.index[pos] ?? -1;
    const last = compact.index[pos + put.length - 1] ?? -1;
    return first > scope.openLine && last < scope.closeLine;
  };
  if (findBlock(put, compact).some((occurrence) => inside(occurrence.pos))) return { status: 'done' };

  const spots: Spot[] = [];
  for (const at of positions) {
    const spot = scope === undefined ? spotInFile(file, lines, at) : spotInScope(file, scope, at);
    if (typeof spot === 'string') return { status: 'skip', reason: spot };
    spots.push(spot);
  }
  const spot = spots[0];
  if (spot === undefined) return { status: 'skip', reason: 'el paso de inserción no dice dónde ("at")' };
  if (spots.some((other) => other.index !== spot.index)) {
    const labels = positions.map((at) => `«${POSITION_LABEL[at]}»`).join(' y ');
    return {
      status: 'skip',
      reason: `posición ambigua: en el ejemplo ${labels} eran el mismo sitio y aquí no; deja una sola en "at"`,
    };
  }

  const available = namesInScope(file, scope, spot.index);
  const missing = (step.needs ?? []).filter((name) => !available.has(name));
  if (missing.length > 0) {
    const where = scope === undefined ? 'en el archivo' : `en ese punto de «${scope.label}»`;
    const names = missing.map((name) => `«${name}»`).join(', ');
    return { status: 'skip', reason: `las líneas nuevas usan ${names}, que aquí no existe ${where}` };
  }
  const repeated = redeclared(file, scope, step.put, relPath);
  if (repeated.length > 0) {
    const where = scope === undefined ? 'en el archivo' : `en «${scope.label}»`;
    const names = repeated.map((name) => `«${name}»`).join(', ');
    return { status: 'skip', reason: `las líneas nuevas declaran ${names}, que aquí ya existe ${where}` };
  }

  const unit = detectIndentUnit(lines);
  let lead = '';
  if (scope !== undefined) {
    const sibling = scope.statements[0];
    lead =
      sibling === undefined
        ? leadingSpace(lines[scope.openLine] ?? '') + unit
        : leadingSpace(lines[lineOf(file, sibling.getStart())] ?? '');
  }
  const placed = reindent(step.put, { exampleLead: '', exampleUnit, targetLead: lead, targetUnit: unit });

  if (scope === undefined && positions[0] === 'after-imports') {
    // Una línea en blanco antes y otra después, tenga las que tenga el destino.
    let next = spot.line;
    while (next < lines.length && isBlank(lines[next] ?? '')) next += 1;
    return {
      status: 'applied',
      lines: [
        ...lines.slice(0, spot.line),
        '',
        ...trimBlank(placed),
        ...(next < lines.length ? [''] : []),
        ...lines.slice(next),
      ],
    };
  }
  return { status: 'applied', lines: [...lines.slice(0, spot.line), ...placed, ...lines.slice(spot.line)] };
}

// ─────────────────────── Aprender una inserción ───────────────────────

/** ¿Es este identificador una referencia a algo declarado en otro sitio (y no una clave o una declaración)? */
function isReference(id: tsMorph.Identifier): boolean {
  const parent = id.getParent();
  if (Node.isPropertyAccessExpression(parent)) return parent.getNameNode() !== id;
  if (Node.isQualifiedName(parent)) return parent.getRight() !== id;
  if (Node.isBindingElement(parent)) return parent.getInitializer() === id;
  if (Node.isJsxOpeningElement(parent) || Node.isJsxSelfClosingElement(parent) || Node.isJsxClosingElement(parent)) {
    return /^[A-Z]/.test(id.getText()); // <div> no es una referencia; <Card> sí.
  }
  if (Node.isTypeParameterDeclaration(parent) || Node.isLabeledStatement(parent)) return false;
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
    Node.isFunctionExpression(parent) ||
    Node.isClassDeclaration(parent) ||
    Node.isInterfaceDeclaration(parent) ||
    Node.isTypeAliasDeclaration(parent)
  ) {
    return parent.getNameNode() !== id;
  }
  return true;
}

/** Nombres que se declaran DENTRO de unos nodos (variables, parámetros, funciones…). */
function declaredInside(nodes: readonly TsNode[]): Set<string> {
  const names = new Set<string>();
  for (const node of nodes) {
    for (const inner of [node, ...node.getDescendants()]) {
      if (Node.isVariableDeclaration(inner) || Node.isParameterDeclaration(inner)) {
        addBindingNames(inner.getNameNode(), names);
      } else if (
        Node.isFunctionDeclaration(inner) ||
        Node.isFunctionExpression(inner) ||
        Node.isClassDeclaration(inner) ||
        Node.isInterfaceDeclaration(inner) ||
        Node.isTypeAliasDeclaration(inner) ||
        Node.isTypeParameterDeclaration(inner)
      ) {
        const name = inner.getName();
        if (name !== undefined) names.add(name);
      }
    }
  }
  return names;
}

const isComment = (line: string): boolean => /^(\/\/|\/\*|\*)/.test(line.trim());

/**
 * ¿Se puede expresar por estructura la inserción de las líneas `[start, end)`
 * del archivo ya editado? Sí cuando son sentencias COMPLETAS (o miembros)
 * directas de un ámbito con nombre —o del archivo— y quedan en una posición
 * con nombre. Devuelve el paso (sin generalizar), o `undefined` si no.
 */
export function learnScopedInsert(
  file: SourceFile,
  lines: readonly string[],
  start: number,
  end: number,
): InsertStep | undefined {
  let first = start;
  let last = end - 1;
  while (first <= last && isBlank(lines[first] ?? '')) first += 1;
  while (last >= first && isBlank(lines[last] ?? '')) last -= 1;
  if (first > last) return undefined;
  const block = lines.slice(start, end);
  if (!block.some(hasText)) return undefined;

  const scope = listScopes(file).find((candidate) => candidate.openLine < first && last < candidate.closeLine);
  const statements = scope === undefined ? file.getStatements() : scope.statements;
  const range = (node: TsNode): [number, number] => [lineOf(file, node.getStart()), lineOf(file, node.getEnd())];

  const covered: TsNode[] = [];
  let index = 0; // Sentencias que quedan por encima del bloque.
  for (const statement of statements) {
    const [from, to] = range(statement);
    if (to < first) index += 1;
    else if (from >= first && to <= last) covered.push(statement);
    else if (from <= last) return undefined; // El bloque corta una sentencia por la mitad.
  }
  // Lo que no es sentencia debe ser comentario.
  const taken = new Set<number>();
  for (const statement of covered) {
    const [from, to] = range(statement);
    for (let line = from; line <= to; line += 1) taken.add(line);
  }
  for (let line = first; line <= last; line += 1) {
    const text = lines[line] ?? '';
    if (!taken.has(line) && !isBlank(text) && !isComment(text)) return undefined;
  }
  const blankBetween = (from: number, to: number): boolean => lines.slice(from, to).every(isBlank);
  const after = index + covered.length;
  const positions: ReplicaPosition[] = [];

  if (scope === undefined) {
    if (covered.length === 0 || covered.some((statement) => Node.isImportDeclaration(statement))) return undefined;
    const previous = statements[index - 1];
    const lastImport = file.getImportDeclarations().at(-1);
    if (previous !== undefined && previous === lastImport && blankBetween(range(previous)[1] + 1, first)) {
      positions.push('after-imports');
    }
    if (after === statements.length && blankBetween(last + 1, lines.length)) positions.push('end');
  } else {
    if (scope.afterOpen.trim() !== '' || scope.beforeClose.trim() !== '') return undefined;
    if (index === 0 && blankBetween(scope.openLine + 1, first)) positions.push('start');
    const next = statements[after];
    if (scope.kind === 'function' && next !== undefined && after === statements.length - 1 && Node.isReturnStatement(next)) {
      if (blankBetween(last + 1, range(next)[0])) positions.push('before-return');
    }
    if (after === statements.length && blankBetween(last + 1, scope.closeLine)) positions.push('end');
  }
  if (positions.length === 0) return undefined;

  // Nombres de fuera que usan las líneas nuevas: deben existir también en cada destino.
  const own = declaredInside(covered);
  const outside = namesInScope(file, scope, index);
  const needs: string[] = [];
  for (const node of covered) {
    for (const id of node.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const name = id.getText();
      if (!own.has(name) && outside.has(name) && isReference(id) && !needs.includes(name)) needs.push(name);
    }
  }

  // Tras los imports las líneas en blanco las pone el motor: no se guardan.
  const put = positions.includes('after-imports') ? trimBlank(dedent(block)) : dedent(block);
  const step: InsertStep = { kind: 'insert', put };
  if (scope !== undefined) step.in = scope.label;
  step.at = positions.length === 1 ? (positions[0] ?? 'end') : positions;
  if (needs.length > 0) step.needs = needs;
  return step;
}
