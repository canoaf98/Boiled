import { execFileSync } from 'node:child_process';

// Identidad y ajustes fijos: las pruebas no dependen de la configuración de git de la máquina.
const FIXED = ['-c', 'user.name=Boiled Test', '-c', 'user.email=test@boiled.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];

/**
 * Ejecuta git DENTRO de un monorepo temporal y devuelve su salida.
 * Solo para pruebas: nunca lo apuntes al repositorio de trabajo.
 */
export function gitIn(root: string, ...args: string[]): string {
  return execFileSync('git', [...FIXED, ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** `git init` + primer commit con todo lo que hay. Devuelve el hash del commit. */
export function initGitRepo(root: string, message = 'base'): string {
  gitIn(root, 'init', '--quiet', '--initial-branch=main');
  return commitAll(root, message);
}

/** Confirma todos los cambios pendientes. Devuelve el hash del commit. */
export function commitAll(root: string, message: string): string {
  gitIn(root, 'add', '-A');
  gitIn(root, 'commit', '--quiet', '--no-verify', '--allow-empty', '-m', message);
  return gitIn(root, 'rev-parse', 'HEAD');
}
