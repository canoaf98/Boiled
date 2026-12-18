// Lectura del cambio de un archivo desde git: su versión base (HEAD u otra
// referencia) frente a la del disco, o el antes y el después de un commit.
// Solo LEE: nunca ejecuta una operación de git que escriba.
import { execFileSync } from 'node:child_process';
import { UserError } from '../errors.ts';
import { readTextIfExists } from '../fs.ts';
import { resolveInside } from '../paths.ts';

export interface ChangeSource {
  /** Referencia con la que se compara el disco. Por defecto `HEAD`. */
  base?: string | undefined;
  /** Commit del que se toma el cambio (antes = su padre, después = él). */
  commit?: string | undefined;
}

export interface FileChange {
  /** Contenido antes del cambio; `undefined` si el archivo no existía (es nuevo). */
  before: string | undefined;
  /** Contenido después del cambio. */
  after: string;
  /** Con qué se comparó, para los mensajes: `HEAD`, `main`, `el commit abc1234`. */
  against: string;
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function git(root: string, args: readonly string[]): GitResult {
  try {
    const stdout = execFileSync('git', [...args], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout, stderr: '' };
  } catch (error) {
    const failure = error as { code?: string; stderr?: string | Buffer };
    if (failure.code === 'ENOENT') {
      throw new UserError('No se encontró el programa "git".', {
        hint: 'mod replicate compara tu archivo con su versión en git: instala git y repite.',
      });
    }
    return { ok: false, stdout: '', stderr: String(failure.stderr ?? '') };
  }
}

function assertCommit(root: string, ref: string, option: string): void {
  if (/^-/.test(ref) || /[\s:]/.test(ref)) {
    throw new UserError(`${option} "${ref}" no es una referencia de git válida.`);
  }
  if (git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).ok) return;
  if (!git(root, ['rev-parse', '--is-inside-work-tree']).ok) {
    throw new UserError('Este monorepo no es un repositorio de git.', {
      hint: 'mod replicate aprende el cambio comparando con git. Empieza con: git init, git add -A y git commit.',
    });
  }
  throw new UserError(
    ref === 'HEAD'
      ? 'El repositorio de git todavía no tiene ningún commit con el que comparar.'
      : `${option} "${ref}" no existe en este repositorio de git.`,
    { hint: ref === 'HEAD' ? 'Haz un primer commit (git add -A y git commit) y después edita el ejemplo.' : 'Míralo con: git log --oneline' },
  );
}

/** Contenido de un archivo en una referencia, o `undefined` si allí no existe. */
function show(root: string, ref: string, relPath: string): string | undefined {
  // "./" hace la ruta relativa a la raíz del monorepo aunque no sea la raíz del repositorio.
  const spec = `${ref}:./${relPath}`;
  if (!git(root, ['cat-file', '-e', spec]).ok) return undefined;
  const result = git(root, ['show', spec]);
  if (!result.ok) throw new UserError(`git no pudo leer "${relPath}" en ${ref}: ${result.stderr.trim()}`);
  return result.stdout;
}

/**
 * Lee el cambio hecho a mano en `relPath` (ruta relativa a `root`, con `/`).
 * Lanza `UserError` si no hay git, si la referencia no existe o si el
 * archivo no está donde debería.
 */
export function readFileChange(root: string, relPath: string, source: ChangeSource = {}): FileChange {
  if (source.commit !== undefined) {
    assertCommit(root, source.commit, '--commit');
    const after = show(root, source.commit, relPath);
    if (after === undefined) {
      throw new UserError(`"${relPath}" no existe en el commit ${source.commit}.`, {
        hint: `Mira qué archivos tocó con: git show --stat ${source.commit}`,
      });
    }
    const hasParent = git(root, ['rev-parse', '--verify', '--quiet', `${source.commit}^^{commit}`]).ok;
    return { before: hasParent ? show(root, `${source.commit}^`, relPath) : undefined, after, against: `el commit ${source.commit}` };
  }

  const base = source.base ?? 'HEAD';
  assertCommit(root, base, '--base');
  const after = readTextIfExists(resolveInside(root, relPath));
  if (after === undefined) {
    throw new UserError(`No existe el archivo de ejemplo "${relPath}".`, {
      hint: 'La ruta de --from es relativa al directorio actual o a la raíz del monorepo.',
    });
  }
  return { before: show(root, base, relPath), after, against: base };
}
