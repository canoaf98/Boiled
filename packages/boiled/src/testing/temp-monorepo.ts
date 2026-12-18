import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type BoiledConfig,
  componentTemplate,
  CONFIG_FILE,
  type Eol,
  fileExists,
  lambdaTemplate,
  parseProps,
  resolveConfig,
  resolveInside,
  setEol,
  type TemplateFile,
  webTemplate,
  type Workspace,
  workspaceAt,
} from '../core/index.ts';

export interface TempWebOptions {
  /** Nombre de la web. Por defecto `admin`. */
  name?: string;
  /** Componentes a crear: `'UserCard'` o `{ name: 'UserCard', props: 'name:string' }`. */
  components?: readonly (string | { name: string; props?: string })[];
}

export interface TempMonorepoOptions {
  /**
   * Lambdas a crear: un número (se llaman `lambda-001`, `lambda-002`…) o la
   * lista de nombres. Por defecto 2.
   */
  lambdas?: number | readonly string[];
  /** `true` crea la web `admin` con el componente `Hello`; también admite detalle. */
  web?: boolean | TempWebOptions;
  /** Fin de línea de todos los archivos generados. Por defecto `'\n'`. */
  eol?: Eol;
  /** Cambios sobre la configuración por defecto de boiled.config.json. */
  config?: Partial<BoiledConfig>;
  /** Archivos extra: ruta relativa → contenido. Se escriben al final (pueden pisar los generados). */
  files?: Readonly<Record<string, string>>;
}

export interface TempMonorepo {
  /** Ruta absoluta de la raíz temporal. */
  root: string;
  /** Workspace ya abierto sobre la raíz (config incluida). */
  workspace: Workspace;
  config: BoiledConfig;
  /** Nombres de las lambdas creadas, en orden. */
  lambdaNames: string[];
  /** Nombre de la web creada, si se pidió. */
  webName: string | undefined;
  /** Ruta absoluta de un archivo del monorepo. */
  path(...segments: string[]): string;
  /** Lee un archivo (ruta relativa a la raíz). Lanza si no existe. */
  read(relPath: string): string;
  /** Escribe un archivo tal cual, creando directorios. */
  write(relPath: string, content: string): void;
  exists(relPath: string): boolean;
  /** Borra el monorepo temporal. Llámalo SIEMPRE en `afterEach`. */
  cleanup(): void;
}

function lambdaNamesFrom(option: TempMonorepoOptions['lambdas']): string[] {
  if (option === undefined) return ['lambda-001', 'lambda-002'];
  if (typeof option !== 'number') return [...option];
  return Array.from({ length: option }, (_, index) => `lambda-${String(index + 1).padStart(3, '0')}`);
}

/**
 * Crea en `os.tmpdir()` un monorepo mínimo pero válido: lerna.json,
 * package.json, boiled.config.json, tsconfig.base.json, el paquete `shared`,
 * N lambdas (con las plantillas reales de core) y, si se pide, una web.
 * No instala dependencias: sirve para probar comandos, no para ejecutar lo generado.
 *
 * @example
 * let repo: TempMonorepo;
 * beforeEach(() => { repo = createTempMonorepo({ lambdas: ['user-create', 'user-delete'] }); });
 * afterEach(() => repo.cleanup());
 */
export function createTempMonorepo(options: TempMonorepoOptions = {}): TempMonorepo {
  // realpath evita sorpresas con rutas cortas de Windows (RUNNER~1) o enlaces de macOS.
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'boiled-test-')));
  const eol = options.eol ?? '\n';
  const config = resolveConfig(options.config ?? {});
  const versions = { '@types/aws-lambda': '^8.10.0', react: '^19.0.0', 'react-dom': '^19.0.0' };

  const write = (relPath: string, content: string): void => {
    const absolute = resolveInside(root, relPath);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, 'utf8');
  };
  const writeAll = (files: readonly TemplateFile[]): void => {
    for (const file of files) write(file.path, setEol(file.content, eol));
  };
  const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
  const { lambdasDir, websDir, packagesDir, scope } = config;

  writeAll([
    { path: 'lerna.json', content: json({ version: '0.0.0', npmClient: 'yarn' }) },
    {
      path: 'package.json',
      content: json({
        name: 'temp-monorepo',
        private: true,
        type: 'module',
        workspaces: [`${packagesDir}/*`, `${lambdasDir}/*`, `${websDir}/*`],
        devDependencies: versions,
      }),
    },
    { path: CONFIG_FILE, content: json(config) },
    { path: 'tsconfig.base.json', content: json({ compilerOptions: { strict: true, noEmit: true } }) },
    {
      path: `${packagesDir}/shared/package.json`,
      content: json({ name: `${scope}/shared`, version: '0.0.0', private: true, type: 'module', main: 'src/index.ts' }),
    },
    {
      path: `${packagesDir}/shared/src/index.ts`,
      content:
        'export function jsonResponse(statusCode: number, body: unknown) {\n' +
        '  return { statusCode, body: JSON.stringify(body) };\n' +
        '}\n',
    },
  ]);

  const lambdaNames = lambdaNamesFrom(options.lambdas);
  for (const name of lambdaNames) writeAll(lambdaTemplate(config, name, versions));

  let webName: string | undefined;
  if (options.web !== undefined && options.web !== false) {
    const web: TempWebOptions = options.web === true ? {} : options.web;
    webName = web.name ?? 'admin';
    const specs = (web.components ?? ['Hello']).map((component) =>
      typeof component === 'string' ? { name: component } : component,
    );
    writeAll(webTemplate(config, webName, versions, specs.map((spec) => spec.name)));
    for (const spec of specs) {
      writeAll(componentTemplate(config, `${websDir}/${webName}`, spec.name, parseProps(spec.props)));
    }
  }

  for (const [relPath, content] of Object.entries(options.files ?? {})) write(relPath, content);

  return {
    root,
    workspace: workspaceAt(root, config),
    config,
    lambdaNames,
    webName,
    path: (...segments) => resolveInside(root, path.join(...segments)),
    read: (relPath) => readFileSync(resolveInside(root, relPath), 'utf8'),
    write,
    exists: (relPath) => fileExists(resolveInside(root, relPath)),
    cleanup: () => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }),
  };
}
