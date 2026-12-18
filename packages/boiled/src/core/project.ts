// Este módulo carga ts-morph, que es pesado. Por eso NO se reexporta desde
// core/index.ts: impórtalo directamente solo en los comandos que lo necesitan.
import path from 'node:path';
import * as tsMorph from 'ts-morph';
import { IndentationText, NewLineKind, Project, QuoteKind, type SourceFile } from 'ts-morph';
import { UserError } from './errors.ts';
import type { ChangePlan } from './plan.ts';

export { tsMorph };

/**
 * Crea un proyecto ts-morph vacío y rápido: no lee tsconfig ni resuelve
 * dependencias, así que abrir 200 archivos es cuestión de milisegundos.
 * El estilo del código generado es: comillas simples y 2 espacios.
 */
export function createTsProject(options: TsProjectOptions = {}): Project {
  // El proyecto se declara antes para que el resolutor pueda consultarlo.
  let project: Project | undefined;
  project = new Project({
    ...(options.inMemory === true ? { useInMemoryFileSystem: true } : {}),
    // Un import relativo solo "llega" a archivos YA cargados en el proyecto;
    // los paquetes (`@boiled/shared`, `react`…) no se resuelven nunca.
    resolutionHost: () => ({
      resolveModuleNames: (moduleNames, containingFile) =>
        moduleNames.map((moduleName) =>
          project === undefined || options.resolveImports === false
            ? undefined
            : resolveLoaded(project, moduleName, containingFile),
        ),
    }),
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    skipLoadingLibFiles: true,
    compilerOptions: { allowJs: false, jsx: tsMorph.ts.JsxEmit.Preserve },
    manipulationSettings: {
      quoteKind: QuoteKind.Single,
      indentationText: IndentationText.TwoSpaces,
      newLineKind: NewLineKind.LineFeed,
      useTrailingCommas: true,
    },
  });
  return project;
}

export interface TsProjectOptions {
  /**
   * Sistema de archivos en memoria: el proyecto no ve el disco en absoluto.
   * Útil cuando tú decides qué texto tiene cada archivo (rutas tipo `/lambdas/x/index.ts`).
   */
  inMemory?: boolean;
  /**
   * Por defecto (`true`) un import relativo se resuelve si apunta a otro
   * archivo cargado, así `rename` alcanza a todos los archivos del proyecto.
   * Con `false` cada archivo queda aislado: nada sale de él.
   */
  resolveImports?: boolean;
}

const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

/**
 * Resuelve un import relativo SOLO si apunta a un archivo cargado en el
 * proyecto. Así un `rename` nunca sigue un import hasta un archivo que
 * `--filter` o `exclude` dejaron fuera (y que después se escribiría).
 */
function resolveLoaded(
  project: Project,
  moduleName: string,
  containingFile: string,
): tsMorph.ts.ResolvedModuleFull | undefined {
  if (!moduleName.startsWith('.')) return undefined;
  const base = path.posix.join(path.posix.dirname(containingFile.replaceAll('\\', '/')), moduleName);
  // `./x.js` puede referirse a `./x.ts`.
  const bases = /\.jsx?$/.test(base) ? [base, base.replace(/\.jsx?$/, '')] : [base];
  for (const candidate of bases.flatMap((item) => RESOLVE_SUFFIXES.map((suffix) => item + suffix))) {
    const found = project.getSourceFile(candidate);
    if (found === undefined) continue;
    const resolvedFileName = found.getFilePath();
    return {
      resolvedFileName,
      extension: resolvedFileName.endsWith('.tsx') ? tsMorph.ts.Extension.Tsx : tsMorph.ts.Extension.Ts,
      isExternalLibraryImport: false,
    };
  }
  return undefined;
}

/** Proyecto ts-morph con un conjunto de archivos ya cargados. */
export interface TsProject {
  project: Project;
  /** Los archivos pedidos, en el mismo orden que `relPaths`. */
  sourceFiles: SourceFile[];
  /** Ruta del archivo relativa a la raíz del plan, con `/`. */
  relPath(sourceFile: SourceFile): string;
  /**
   * Pasa al plan los archivos cuyo texto cambió. Devuelve sus rutas.
   * Es la ÚNICA forma de guardar: nunca llames a `project.save()`.
   */
  stage(): string[];
}

/**
 * Abre archivos TypeScript con ts-morph leyendo su contenido A TRAVÉS del
 * plan (así ve cambios pendientes de pasos anteriores).
 *
 * @example
 * const plan = ctx.plan();
 * const files = resolveTargets(ctx.workspace(), 'handlers', { filter: ctx.common.filter });
 * const ts = openTsProject(plan, files);
 * for (const file of ts.sourceFiles) file.getFunction('viejo')?.rename('nuevo');
 * ts.stage();
 * return ctx.finish(plan);
 */
export function openTsProject(plan: ChangePlan, relPaths: readonly string[]): TsProject {
  const project = createTsProject();
  const sourceFiles = relPaths.map((relPath) => {
    const text = plan.read(relPath);
    if (text === undefined) {
      throw new UserError(`No se puede abrir "${plan.rel(relPath)}": el archivo no existe.`);
    }
    return project.createSourceFile(plan.abs(relPath), text, { overwrite: true });
  });
  const relPath = (sourceFile: SourceFile): string => plan.rel(sourceFile.getFilePath());
  return {
    project,
    sourceFiles,
    relPath,
    stage: () => stageProjectChanges(plan, project.getSourceFiles()),
  };
}

/**
 * Registra en el plan cada archivo cuyo texto en ts-morph difiere del que
 * ve el plan. El plan se encarga de conservar el fin de línea original.
 * Los archivos nuevos (creados con `project.createSourceFile`) se crean.
 */
export function stageProjectChanges(plan: ChangePlan, sourceFiles: readonly SourceFile[]): string[] {
  const changed: string[] = [];
  for (const sourceFile of sourceFiles) {
    const relPath = plan.rel(sourceFile.getFilePath());
    const text = sourceFile.getFullText();
    const didChange = plan.exists(relPath) ? plan.modify(relPath, text) : plan.create(relPath, text) !== 'unchanged';
    if (didChange) changed.push(relPath);
  }
  return changed;
}
