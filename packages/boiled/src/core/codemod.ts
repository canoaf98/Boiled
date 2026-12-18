// Contrato entre `boiled new codemod` (que genera el script) y
// `boiled mod run` (que lo ejecuta). Solo tipos + el cargador.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Project, SourceFile } from 'ts-morph';
import { UserError } from './errors.ts';
import { fileExists } from './fs.ts';
import { CLI } from './help.ts';
import type { Output } from './output.ts';
import { toPosix } from './paths.ts';
import type { ChangePlan } from './plan.ts';
import type { Replica } from './replicate/types.ts';
import { isReplicaLike, parseReplica } from './replicate/validate.ts';
import type { Workspace } from './workspace.ts';

/** Lo que recibe un codemod propio. */
export interface CodemodApi {
  /** Proyecto ts-morph con los archivos objetivo ya cargados. */
  project: Project;
  /**
   * Los archivos de esta llamada. `boiled mod run` llama al codemod UNA VEZ
   * POR ARCHIVO (así un fallo no arrastra a los demás), de modo que aquí llega
   * solo ese archivo. Todos los objetivos siguen en `project.getSourceFiles()`.
   */
  sourceFiles: SourceFile[];
  /** El archivo de esta llamada (el mismo que `sourceFiles[0]`). */
  sourceFile: SourceFile;
  /** Valores de `--arg`, en orden: `mod run --script x.ts --arg 30` → `['30']`. */
  args: readonly string[];
  /** Ruta de un archivo relativa a la raíz, con `/`. */
  relPath(sourceFile: SourceFile): string;
  workspace: Workspace;
  /** Plan de cambios, por si el codemod quiere tocar archivos que no son TypeScript. */
  plan: ChangePlan;
  out: Output;
  /**
   * El módulo `ts-morph` completo (`SyntaxKind`, `Node`…). Se pasa como valor
   * para que el script no necesite importarlo ni tenerlo instalado cerca.
   */
  tsMorph: typeof import('ts-morph');
  /**
   * Ayudas para tocar imports sin duplicarlos: `imports.ensureNamedImport(file, '@boiled/shared', { name: 'withLogging', alias: undefined })`,
   * `ensureDefaultImport`, `moduleScopeNames`… Las mismas que usan `mod add-import` y `mod wrap-handler`.
   */
  imports: typeof import('./imports.ts');
}

/**
 * Un codemod propio: función exportada por defecto en el script.
 * Modifica `sourceFiles` en memoria; no hace falta guardar ni devolver nada.
 */
export type Codemod = (api: CodemodApi) => void | Promise<void>;

/**
 * Lo que puede exportar por defecto un script de `codemods/`:
 * - una función `Codemod` (la escribe una persona con ts-morph; ver `boiled new codemod`), o
 * - una `Replica`: los datos de un cambio aprendido de un ejemplo (ver `boiled mod replicate`).
 */
export type LoadedScript = { kind: 'codemod'; codemod: Codemod } | { kind: 'replica'; replica: Replica };

/**
 * Carga un script de codemod y devuelve su función por defecto.
 * `scriptPath` puede ser absoluto o relativo a `cwd`.
 */
export async function loadCodemod(scriptPath: string, cwd: string): Promise<Codemod> {
  const loaded = await loadScript(scriptPath, cwd);
  if (loaded.kind === 'replica') {
    throw new UserError(`El script "${toPosix(scriptPath)}" es una réplica, no una función Codemod.`, {
      hint: `Ejecútala con: ${CLI} mod run --script ${toPosix(scriptPath)}`,
    });
  }
  return loaded.codemod;
}

/**
 * Carga un script de `codemods/` y dice qué es: una función `Codemod` o una
 * réplica (ya validada). `scriptPath` puede ser absoluto o relativo a `cwd`.
 */
export async function loadScript(scriptPath: string, cwd: string): Promise<LoadedScript> {
  const absolute = path.resolve(cwd, scriptPath);
  if (!fileExists(absolute)) {
    throw new UserError(`No existe el script de codemod "${toPosix(scriptPath)}".`, {
      hint: `Crea uno con: ${CLI} new codemod <nombre>`,
    });
  }
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(absolute).href);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UserError(`No se pudo cargar el codemod "${toPosix(scriptPath)}": ${reason}`);
  }
  const exported = (loaded as { default?: unknown }).default;
  if (isReplicaLike(exported)) return { kind: 'replica', replica: parseReplica(exported, toPosix(scriptPath)) };
  if (typeof exported !== 'function') {
    throw new UserError(`El codemod "${toPosix(scriptPath)}" debe exportar una función por defecto.`, {
      hint: 'Ejemplo: export default ({ sourceFiles }) => { ... }',
    });
  }
  return { kind: 'codemod', codemod: exported as Codemod };
}
