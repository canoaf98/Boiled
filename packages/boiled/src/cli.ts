// Entrada del CLI: `yarn boiled <comando>`. Toda la lógica vive en app.ts
// para poder probarla en proceso; aquí solo se conecta con el proceso real.
import { runCli } from './app.ts';

const useColor = process.stdout.isTTY === true && process.env['NO_COLOR'] === undefined;

process.exitCode = await runCli(process.argv.slice(2), { cwd: process.cwd(), color: useColor });
