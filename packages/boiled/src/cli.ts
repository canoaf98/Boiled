// Entrada del CLI: `yarn boiled <comando>`. Toda la lógica vive en app.ts
// para poder probarla en proceso; aquí solo se conecta con el proceso real.
import { runCli } from './app.ts';
import { pipeWriter } from './core/output.ts';

const useColor = process.stdout.isTTY === true && process.env['NO_COLOR'] === undefined;

process.exitCode = await runCli(process.argv.slice(2), {
  cwd: process.cwd(),
  color: useColor,
  // "boiled … | head": si el lector cierra la tubería, se deja de escribir sin reventar.
  stdout: pipeWriter(process.stdout),
  stderr: pipeWriter(process.stderr),
});
