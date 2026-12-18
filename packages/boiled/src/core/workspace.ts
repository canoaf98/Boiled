import { existsSync } from 'node:fs';
import path from 'node:path';
import { type BoiledConfig, loadConfig } from './config.ts';
import { UserError } from './errors.ts';
import { dirExists } from './fs.ts';
import { findRoot, relPosix, resolveInside, ROOT_MARKER, toPosix } from './paths.ts';

/**
 * El monorepo sobre el que trabaja un comando: su raíz y su configuración.
 * Se obtiene con `ctx.workspace()` dentro de un comando.
 */
export interface Workspace {
  /** Ruta absoluta de la raíz (donde está `lerna.json`). */
  readonly root: string;
  readonly config: BoiledConfig;
  /** Ruta absoluta a partir de segmentos relativos a la raíz. Lanza si se sale de ella. */
  abs(...segments: string[]): string;
  /** Ruta relativa a la raíz, con `/`. Acepta rutas absolutas o relativas a la raíz. */
  rel(filePath: string): string;
}

export interface OpenWorkspaceOptions {
  /** Directorio desde el que se ejecuta el comando. */
  cwd: string;
  /** Valor de `--root`. Si falta, se busca `lerna.json` hacia arriba desde `cwd`. */
  root?: string | undefined;
}

/** Crea un `Workspace` para una raíz ya conocida, sin buscar ni validar `lerna.json`. */
export function workspaceAt(root: string, config: BoiledConfig = loadConfig(root)): Workspace {
  const absoluteRoot = path.resolve(root);
  return {
    root: absoluteRoot,
    config,
    abs: (...segments) => resolveInside(absoluteRoot, path.join(...segments)),
    rel: (filePath) => relPosix(absoluteRoot, resolveInside(absoluteRoot, filePath)),
  };
}

/**
 * Localiza la raíz del monorepo y carga su configuración.
 * Lanza `UserError` si no se encuentra ninguna raíz, o si `--root` apunta a un
 * directorio sin `lerna.json` (un `--root` mal escrito no es un monorepo vacío).
 */
export function openWorkspace(options: OpenWorkspaceOptions): Workspace {
  if (options.root !== undefined) {
    const root = path.resolve(options.cwd, options.root);
    if (!dirExists(root)) {
      throw new UserError(`El directorio de --root no existe: "${toPosix(root)}".`);
    }
    if (!existsSync(path.join(root, ROOT_MARKER))) {
      // Un --root mal escrito no debe pasar por un monorepo vacío ("0 lambdas").
      const real = findRoot(root);
      throw new UserError(`El directorio de --root no es la raíz de un monorepo: en "${toPosix(root)}" no hay ${ROOT_MARKER}.`, {
        hint:
          real === undefined
            ? `--root debe apuntar a la carpeta que tiene ${ROOT_MARKER}. Para crear un monorepo de práctica: yarn boiled demo seed --dir <dir> --write`
            : `La raíz está más arriba: --root "${toPosix(real)}"`,
      });
    }
    return workspaceAt(root);
  }

  const root = findRoot(options.cwd);
  if (root === undefined) {
    throw new UserError(
      `No se encontró ${ROOT_MARKER} en "${toPosix(path.resolve(options.cwd))}" ni en sus directorios padre.`,
      { hint: 'Ejecuta el comando dentro del monorepo o indica la raíz con --root <dir>.' },
    );
  }
  return workspaceAt(root);
}
