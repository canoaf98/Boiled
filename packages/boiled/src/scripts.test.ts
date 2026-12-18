import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Pruebas de los atajos de terminal de scripts/. Solo LEEN el repositorio
// (git rev-parse, git diff): no escriben nada.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const script = path.join(repoRoot, 'scripts', 'test-changed.ps1');
const insideGit = existsSync(path.join(repoRoot, '.git'));

describe('scripts/test-changed.ps1', () => {
  // Un .ps1 llamado con "&" corre en TU terminal: si cambia de carpeta y no vuelve, te mueve a ti.
  it.skipIf(process.platform !== 'win32' || !insideGit)(
    'deja la terminal en la carpeta donde estaba, también cuando sale con error',
    () => {
      const start = path.join(repoRoot, 'packages', 'boiled');
      const command = [
        `& '${script}' -List HEAD | Out-Null`,
        `"tras-ok=$((Get-Location).Path)"`,
        `& '${script}' rama-que-no-existe 2>$null | Out-Null`,
        `"tras-error=$((Get-Location).Path) codigo=$LASTEXITCODE"`,
      ].join('; ');
      const res = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
        cwd: start,
        encoding: 'utf8',
      });

      const here = path.resolve(start).toLowerCase();
      const lines = res.stdout.toLowerCase().split(/\r?\n/);
      expect(lines).toContain(`tras-ok=${here}`);
      expect(lines).toContain(`tras-error=${here} codigo=2`);
    },
    30_000,
  );
});
