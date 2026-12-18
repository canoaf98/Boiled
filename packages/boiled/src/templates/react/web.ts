// Plantilla de `boiled new web`: es `webTemplate` de core (la misma que usan
// `demo seed` y las pruebas). Aquí solo queda lo propio del comando: avisar
// de las dependencias cuya versión no está en el package.json raíz.
import {
  type BoiledConfig,
  COMPONENTS_BARREL,
  componentsBarrelPath,
  type TemplateFile,
  type Versions,
  webTemplate,
} from '../../core/index.ts';

export { COMPONENTS_BARREL };

/** Dependencias que usa una web generada; sus versiones se copian del package.json raíz. */
export const WEB_DEPENDENCIES = [
  'react',
  'react-dom',
  '@types/react',
  '@types/react-dom',
  '@vitejs/plugin-react',
  'vite',
] as const;

/** Ruta (relativa a la raíz) del barril de componentes de una web. */
export const barrelPath = componentsBarrelPath;

/** Archivos de una web nueva. `name` debe venir ya validado (kebab-case). */
export function reactWebTemplate(config: BoiledConfig, name: string, versions: Versions = {}): TemplateFile[] {
  return webTemplate(config, name, versions);
}

/** Dependencias de la web que la raíz no declara (se generarían con versión `*`). */
export function missingWebVersions(versions: Versions): string[] {
  return WEB_DEPENDENCIES.filter((name) => versions[name] === undefined);
}
