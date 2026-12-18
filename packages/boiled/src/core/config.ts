import path from 'node:path';
import { UserError } from './errors.ts';
import { isRecord, readJsonIfExists } from './fs.ts';

/** Nombre del archivo de configuración, en la raíz del monorepo. */
export const CONFIG_FILE = 'boiled.config.json';

/** Configuración de Boiled. Todas las rutas son relativas a la raíz. */
export interface BoiledConfig {
  /** Scope de npm de los paquetes generados, p. ej. `@boiled`. */
  scope: string;
  /** Directorio con una carpeta por lambda. */
  lambdasDir: string;
  /** Directorio con una carpeta por web (React + Vite). */
  websDir: string;
  /** Directorio de paquetes compartidos. */
  packagesDir: string;
  /** Directorio donde viven los codemods propios (`boiled new codemod`). */
  codemodsDir: string;
  /** Carpeta de componentes dentro de cada web. */
  componentsDir: string;
  /** Archivo del handler dentro de cada lambda. */
  handlerFile: string;
  /** Archivo con las pruebas unitarias de cada lambda. */
  testFile: string;
  /** Nombre con el que cada lambda exporta su handler. */
  handlerExport: string;
  /**
   * Globs (relativos a la raíz) que los cambios en masa nunca tocan.
   * P. ej. `["packages/boiled/**"]` para que el CLI no se modifique a sí mismo.
   */
  exclude: string[];
}

/** Las claves de la configuración cuyo valor es un texto. */
type StringKey = Exclude<keyof BoiledConfig, 'exclude'>;

export const DEFAULT_CONFIG: Readonly<BoiledConfig> = Object.freeze({
  scope: '@boiled',
  lambdasDir: 'lambdas',
  websDir: 'webs',
  packagesDir: 'packages',
  codemodsDir: 'codemods',
  componentsDir: 'src/components',
  handlerFile: 'index.ts',
  testFile: 'index.test.ts',
  handlerExport: 'handler',
  exclude: [],
});

const PATH_KEYS = [
  'lambdasDir',
  'websDir',
  'packagesDir',
  'codemodsDir',
  'componentsDir',
  'handlerFile',
  'testFile',
] as const satisfies readonly StringKey[];

/**
 * Valida un objeto de configuración parcial y lo completa con los valores
 * por defecto. `label` es el nombre que aparece en los mensajes de error.
 */
export function resolveConfig(raw: unknown, label: string = CONFIG_FILE): BoiledConfig {
  if (raw === undefined) return { ...DEFAULT_CONFIG, exclude: [] };
  if (!isRecord(raw)) {
    throw new UserError(`${label} debe contener un objeto JSON.`);
  }

  const config: BoiledConfig = { ...DEFAULT_CONFIG, exclude: [] };
  if (raw['exclude'] !== undefined) {
    const exclude = raw['exclude'];
    if (!Array.isArray(exclude) || !exclude.every((item) => typeof item === 'string')) {
      throw new UserError(`${label}: "exclude" debe ser una lista de globs (textos).`);
    }
    config.exclude = exclude.map((item) => item.replaceAll('\\', '/'));
  }

  const stringKeys = (Object.keys(DEFAULT_CONFIG) as (keyof BoiledConfig)[]).filter(
    (key): key is StringKey => key !== 'exclude',
  );
  for (const key of stringKeys) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.trim() === '') {
      throw new UserError(`${label}: "${key}" debe ser un texto no vacío.`);
    }
    config[key] = value;
  }

  for (const key of PATH_KEYS) {
    const value = config[key];
    const segments = value.split(/[\\/]/);
    if (path.isAbsolute(value) || segments.includes('..')) {
      throw new UserError(
        `${label}: "${key}" debe ser una ruta relativa dentro del monorepo (valor: "${value}").`,
      );
    }
    config[key] = segments.filter((segment) => segment !== '' && segment !== '.').join('/');
  }

  if (!/^@[a-z0-9][a-z0-9._-]*$/.test(config.scope)) {
    throw new UserError(`${label}: "scope" debe tener la forma "@nombre" (valor: "${config.scope}").`);
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(config.handlerExport)) {
    throw new UserError(`${label}: "handlerExport" debe ser un identificador válido.`);
  }
  return config;
}

/**
 * Carga `boiled.config.json` de la raíz. Si el archivo no existe se usan
 * los valores por defecto; si existe pero está mal, lanza `UserError`.
 */
export function loadConfig(root: string): BoiledConfig {
  const file = path.join(root, CONFIG_FILE);
  return resolveConfig(readJsonIfExists(file), CONFIG_FILE);
}
