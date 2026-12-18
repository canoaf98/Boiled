// Registro de comandos. Cada entrada dice qué comandos aporta un módulo y
// cómo cargarlo. Los módulos se cargan bajo demanda (import dinámico) para
// que el CLI arranque rápido: solo se carga el del comando que se ejecuta.
//
// Para implementar un comando NO hace falta tocar este archivo: basta con
// reemplazar el cuerpo de `run` en su módulo. Ver CONTRATO.md.
import type { CommandDef } from '../core/index.ts';

/** Forma que debe tener todo módulo de `commands/`. */
export interface CommandModule {
  commands: readonly CommandDef[];
}

export interface RegistryEntry {
  /** Nombres completos de los comandos que exporta el módulo, en orden. */
  names: readonly string[];
  load(): Promise<CommandModule>;
}

export const registry: readonly RegistryEntry[] = [
  { names: ['new lambda'], load: () => import('./new/lambda.ts') },
  { names: ['new function'], load: () => import('./new/function.ts') },
  { names: ['new component'], load: () => import('./new/component.ts') },
  { names: ['new web'], load: () => import('./new/web.ts') },
  { names: ['new codemod'], load: () => import('./new/codemod.ts') },
  { names: ['list'], load: () => import('./list.ts') },
  { names: ['find text'], load: () => import('./find/text.ts') },
  {
    names: ['find function', 'find import', 'find call', 'find export'],
    load: () => import('./find/ast.ts'),
  },
  { names: ['mod rename-function'], load: () => import('./mod/rename-function.ts') },
  {
    names: ['mod add-import', 'mod remove-import', 'mod replace-import'],
    load: () => import('./mod/imports.ts'),
  },
  { names: ['mod wrap-handler'], load: () => import('./mod/wrap-handler.ts') },
  { names: ['mod add-test'], load: () => import('./mod/add-test.ts') },
  { names: ['mod replace-text'], load: () => import('./mod/replace-text.ts') },
  { names: ['mod set-package-field'], load: () => import('./mod/set-package-field.ts') },
  { names: ['mod replicate'], load: () => import('./mod/replicate.ts') },
  { names: ['mod run'], load: () => import('./mod/run.ts') },
  { names: ['demo seed'], load: () => import('./demo/seed.ts') },
];

/** Todos los nombres de comando, en el orden de la ayuda. */
export function commandNames(entries: readonly RegistryEntry[] = registry): string[] {
  return entries.flatMap((entry) => [...entry.names]);
}

/** Carga solo el módulo que contiene `name` y devuelve su definición. */
export async function loadCommand(
  name: string,
  entries: readonly RegistryEntry[] = registry,
): Promise<CommandDef | undefined> {
  const entry = entries.find((candidate) => candidate.names.includes(name));
  if (entry === undefined) return undefined;
  const module = await entry.load();
  return module.commands.find((command) => command.name === name);
}

/** Carga todos los módulos (para la ayuda). Devuelve los comandos en el orden del registro. */
export async function loadAllCommands(entries: readonly RegistryEntry[] = registry): Promise<CommandDef[]> {
  const modules = await Promise.all(entries.map((entry) => entry.load()));
  return entries.flatMap((entry, index) =>
    entry.names.flatMap((name) => {
      const command = modules[index]?.commands.find((candidate) => candidate.name === name);
      return command === undefined ? [] : [command];
    }),
  );
}
