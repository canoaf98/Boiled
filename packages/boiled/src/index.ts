// Entrada pública de @boiled/cli. Sirve sobre todo para tipar codemods propios:
//   import type { Codemod } from '@boiled/cli';
export * from './core/index.ts';
export type { TsProject } from './core/project.ts';
export { runCli } from './app.ts';
export type { CliIo } from './app.ts';
