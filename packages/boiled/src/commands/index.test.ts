import { describe, expect, it } from 'vitest';
import { groupOf, GROUPS } from '../core/index.ts';
import { commandNames, loadAllCommands, loadCommand, registry } from './index.ts';

// Estas pruebas vigilan el CONTRATO del registro, no el comportamiento de cada
// comando: deben seguir pasando cuando los stubs se sustituyan por código real.
describe('registro de comandos', () => {
  it('incluye todos los comandos de la arquitectura, sin repetidos', () => {
    const names = commandNames();
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([
      'new lambda',
      'new function',
      'new component',
      'new web',
      'new codemod',
      'list',
      'find text',
      'find function',
      'find import',
      'find call',
      'find export',
      'mod rename-function',
      'mod add-import',
      'mod remove-import',
      'mod replace-import',
      'mod wrap-handler',
      'mod add-test',
      'mod replace-text',
      'mod set-package-field',
      'mod run',
      'demo seed',
    ]);
  });

  it('cada módulo exporta exactamente los comandos que declara', async () => {
    for (const entry of registry) {
      const module = await entry.load();
      expect(module.commands.map((command) => command.name)).toEqual([...entry.names]);
    }
  });

  it('cada comando tiene ayuda completa y coherente', async () => {
    const commands = await loadAllCommands();
    expect(commands).toHaveLength(commandNames().length);
    for (const command of commands) {
      expect(command.summary.trim(), command.name).not.toBe('');
      expect(command.usage.startsWith(command.name), command.name).toBe(true);
      expect(GROUPS[groupOf(command)], command.name).toBeDefined();
      expect(typeof command.run, command.name).toBe('function');
      for (const option of Object.values(command.options ?? {})) {
        expect(option.description.trim(), command.name).not.toBe('');
      }
    }
  });

  it('loadCommand carga solo el comando pedido', async () => {
    expect((await loadCommand('mod remove-import'))?.name).toBe('mod remove-import');
    expect(await loadCommand('no existe')).toBeUndefined();
  });
});
