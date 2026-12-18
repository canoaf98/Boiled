// Helpers para probar comandos. Uso típico en un *.test.ts:
//   import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';
export { createTempMonorepo } from './temp-monorepo.ts';
export type { TempMonorepo, TempMonorepoOptions, TempWebOptions } from './temp-monorepo.ts';
export { runCommand } from './run-command.ts';
export type { RunOptions, RunResult } from './run-command.ts';
export { commitAll, gitIn, initGitRepo } from './git.ts';
