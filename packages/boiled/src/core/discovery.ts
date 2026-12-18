import path from 'node:path';
import fg from 'fast-glob';
import { UserError } from './errors.ts';
import { fileExists, isRecord, listDirs, readJsonIfExists } from './fs.ts';
import { createFilter } from './filter.ts';
import { isPascalCase } from './names.ts';
import { toPosix } from './paths.ts';
import type { Workspace } from './workspace.ts';

export type UnitKind = 'lambda' | 'web' | 'package';

/** Una "unidad" del monorepo: una lambda, una web o un paquete. */
export interface UnitInfo {
  kind: UnitKind;
  /** Nombre del directorio, p. ej. `user-create`. */
  name: string;
  /** Campo `name` de su package.json, si lo tiene. */
  packageName: string | undefined;
  /** Ruta absoluta del directorio. */
  dir: string;
  /** Ruta del directorio relativa a la raíz, con `/`. */
  relDir: string;
}

export interface LambdaInfo extends UnitInfo {
  kind: 'lambda';
  /** Ruta relativa del handler, p. ej. `lambdas/user-create/index.ts`. */
  handlerPath: string;
  /** Ruta relativa de sus pruebas, exista o no el archivo. */
  testPath: string;
  hasTest: boolean;
}

export interface WebInfo extends UnitInfo {
  kind: 'web';
  /** Carpeta de componentes relativa a la raíz, exista o no. */
  componentsDir: string;
}

export interface PackageInfo extends UnitInfo {
  kind: 'package';
}

export interface ComponentInfo {
  /** Nombre del componente, p. ej. `UserCard`. */
  name: string;
  /** Nombre de la web a la que pertenece. */
  web: string;
  /** Ruta relativa del archivo `.tsx`. */
  file: string;
  /** Ruta relativa de su prueba, o `undefined` si no tiene. */
  testFile: string | undefined;
}

export interface DiscoverOptions {
  /** Valores de `--filter`. Se comparan con la ruta del directorio y de sus archivos clave. */
  filter?: readonly string[];
}

function readPackageName(dir: string): string | undefined {
  const pkg = readJsonIfExists(path.join(dir, 'package.json'));
  return isRecord(pkg) && typeof pkg['name'] === 'string' ? pkg['name'] : undefined;
}

/** Compila `options.filter` una vez; el resultado dice si alguna de las rutas pasa. */
function filterOf(ws: Workspace, options: DiscoverOptions): (...relPaths: string[]) => boolean {
  const filter = createFilter(options.filter, { root: ws.root });
  return (...relPaths) => relPaths.some((relPath) => filter(relPath));
}

/**
 * Lista las lambdas: cada subdirectorio de `lambdasDir` que tiene handler
 * (`index.ts`). Ordenadas por nombre.
 */
export function discoverLambdas(ws: Workspace, options: DiscoverOptions = {}): LambdaInfo[] {
  const { lambdasDir, handlerFile, testFile } = ws.config;
  const base = ws.abs(lambdasDir);
  const lambdas: LambdaInfo[] = [];
  const passes = filterOf(ws, options);
  for (const name of listDirs(base)) {
    const dir = path.join(base, name);
    if (!fileExists(path.join(dir, handlerFile))) continue;
    const relDir = `${lambdasDir}/${name}`;
    const handlerPath = `${relDir}/${handlerFile}`;
    const testPath = `${relDir}/${testFile}`;
    if (!passes(relDir, handlerPath, testPath)) continue;
    lambdas.push({
      kind: 'lambda',
      name,
      packageName: readPackageName(dir),
      dir,
      relDir,
      handlerPath,
      testPath,
      hasTest: fileExists(path.join(dir, testFile)),
    });
  }
  return lambdas;
}

function discoverWithPackageJson<K extends UnitKind>(
  ws: Workspace,
  kind: K,
  baseRel: string,
  options: DiscoverOptions,
): (UnitInfo & { kind: K })[] {
  const base = ws.abs(baseRel);
  const units: (UnitInfo & { kind: K })[] = [];
  const passes = filterOf(ws, options);
  for (const name of listDirs(base)) {
    const dir = path.join(base, name);
    if (!fileExists(path.join(dir, 'package.json'))) continue;
    const relDir = `${baseRel}/${name}`;
    if (!passes(relDir, `${relDir}/package.json`)) continue;
    units.push({ kind, name, packageName: readPackageName(dir), dir, relDir });
  }
  return units;
}

/** Lista las webs: cada subdirectorio de `websDir` con package.json. */
export function discoverWebs(ws: Workspace, options: DiscoverOptions = {}): WebInfo[] {
  return discoverWithPackageJson(ws, 'web', ws.config.websDir, options).map((web) => ({
    ...web,
    componentsDir: `${web.relDir}/${ws.config.componentsDir}`,
  }));
}

/** Lista los paquetes: cada subdirectorio de `packagesDir` con package.json. */
export function discoverPackages(ws: Workspace, options: DiscoverOptions = {}): PackageInfo[] {
  return discoverWithPackageJson(ws, 'package', ws.config.packagesDir, options);
}

/** Lambdas + webs + paquetes, en ese orden. */
export function discoverUnits(ws: Workspace, options: DiscoverOptions = {}): UnitInfo[] {
  return [
    ...discoverLambdas(ws, options),
    ...discoverWebs(ws, options),
    ...discoverPackages(ws, options),
  ];
}

/** ¿Es `.../Nombre/Nombre.tsx`, con el nombre en PascalCase? Es lo que crea `new component`. */
function isComponentFolderFile(relFile: string): boolean {
  const base = path.posix.basename(relFile, '.tsx');
  return isPascalCase(base) && path.posix.basename(path.posix.dirname(relFile)) === base;
}

export interface DiscoverComponentsOptions extends DiscoverOptions {
  /** Limita la búsqueda a una web (por nombre de directorio). */
  web?: string;
}

/**
 * Lista los componentes de React de cada web:
 * - cada `.tsx` dentro de `componentsDir` que no sea una prueba (si se llama
 *   `index.tsx`, el nombre del componente es el de su carpeta);
 * - y, en el resto de la web, las carpetas con la forma que genera
 *   `boiled new component --dir <carpeta>`: `<Nombre>/<Nombre>.tsx`.
 */
export function discoverComponents(
  ws: Workspace,
  options: DiscoverComponentsOptions = {},
): ComponentInfo[] {
  const filter = createFilter(options.filter, { root: ws.root });
  const components: ComponentInfo[] = [];
  for (const web of discoverWebs(ws)) {
    if (options.web !== undefined && options.web !== web.name) continue;
    const inComponentsDir = `${web.componentsDir}/`;
    const files = fg
      .sync('**/*.tsx', {
        cwd: web.dir,
        ignore: ['**/*.test.tsx', '**/*.stories.tsx', '**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**'],
        onlyFiles: true,
        followSymbolicLinks: false,
      })
      .map((file) => `${web.relDir}/${toPosix(file)}`)
      // Fuera de componentsDir solo cuenta la carpeta de componente: Nombre/Nombre.tsx.
      .filter((relFile) => relFile.startsWith(inComponentsDir) || isComponentFolderFile(relFile))
      .sort((a, b) => a.localeCompare(b, 'en'));
    for (const relFile of files) {
      if (!filter(relFile)) continue;
      const base = path.posix.basename(relFile, '.tsx');
      const name = base === 'index' ? path.posix.basename(path.posix.dirname(relFile)) : base;
      const testFile = relFile.replace(/\.tsx$/, '.test.tsx');
      components.push({
        name,
        web: web.name,
        file: relFile,
        testFile: fileExists(ws.abs(testFile)) ? testFile : undefined,
      });
    }
  }
  return components;
}

const KIND_LABEL: Record<UnitKind, string> = {
  lambda: 'la lambda',
  web: 'la web',
  package: 'el paquete',
};

/**
 * Busca una unidad por nombre de directorio (`shared`), nombre de paquete
 * (`@boiled/shared`) o ruta relativa (`packages/shared`). Lanza `UserError`
 * con la lista de candidatos si no existe o si el nombre es ambiguo.
 *
 * @example
 * const pkg = findUnit(ws, ctx.args.requireString('in'), ['package', 'lambda']);
 */
export function findUnit(
  ws: Workspace,
  ref: string,
  kinds: readonly UnitKind[] = ['lambda', 'web', 'package'],
): UnitInfo {
  const wanted = toPosix(ref).replace(/^\.\//, '').replace(/\/$/, '');
  const candidates = discoverUnits(ws).filter((unit) => kinds.includes(unit.kind));
  const matches = candidates.filter(
    (unit) => unit.name === wanted || unit.packageName === wanted || unit.relDir === wanted,
  );
  const what = kinds.map((kind) => KIND_LABEL[kind]).join(' o ');
  if (matches.length === 1 && matches[0] !== undefined) return matches[0];
  if (matches.length > 1) {
    throw new UserError(`"${ref}" es ambiguo: coincide con ${matches.map((m) => m.relDir).join(', ')}.`, {
      hint: 'Usa la ruta relativa para elegir uno.',
    });
  }
  const available = candidates.map((unit) => unit.name).join(', ');
  throw new UserError(`No se encontró ${what} "${ref}".`, {
    hint: available === '' ? 'Todavía no hay ninguno.' : `Disponibles: ${available}.`,
  });
}

/**
 * A qué lambda, web o paquete pertenece un archivo: su directorio
 * (`lambdas/user-create`). Lo que no cuelga de ninguno va a `(raíz)`.
 * Es puro texto (no mira el disco), así que sirve para miles de rutas.
 */
export function unitOf(ws: Workspace, file: string): string {
  const { lambdasDir, websDir, packagesDir } = ws.config;
  for (const base of [lambdasDir, websDir, packagesDir]) {
    if (!file.startsWith(`${base}/`)) continue;
    const rest = file.slice(base.length + 1).split('/');
    // Un archivo suelto en `lambdas/` no pertenece a ninguna lambda.
    if (rest.length > 1 && rest[0] !== undefined) return `${base}/${rest[0]}`;
  }
  return '(raíz)';
}
