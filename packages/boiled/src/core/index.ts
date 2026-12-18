// API compartida del CLI. Los comandos importan desde aquí:
//   import { defineCommand, resolveTargets, UserError } from '../../core/index.ts';
//
// Excepción: `core/project.ts` (ts-morph) se importa directamente, porque es
// pesado y solo lo necesitan los comandos que analizan código.
export * from './args.ts';
export * from './codemod.ts';
export * from './command.ts';
export * from './config.ts';
export * from './discovery.ts';
export * from './eol.ts';
export * from './errors.ts';
export * from './filter.ts';
export * from './fs.ts';
export * from './help.ts';
export * from './names.ts';
export * from './output.ts';
export * from './paths.ts';
export * from './plan.ts';
export * from './regex.ts';
export type * from './replicate/types.ts';
export * from './targets.ts';
export * from './templates.ts';
export * from './workspace.ts';
