import { describe, expect, it } from 'vitest';
import { CLI, groupOf, GROUPS, renderCommandHelp, renderGlobalHelp } from '../core/index.ts';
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
      'mod replicate',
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

  it('la ayuda no repite la nota "se puede repetir"', async () => {
    for (const command of await loadAllCommands()) {
      const repeated = renderCommandHelp(command).match(/se puede repetir/gi) ?? [];
      const multiple = Object.values(command.options ?? {}).filter((option) => option.multiple === true).length;
      // Una por opción repetible propia, más la de --filter si el comando lo usa.
      expect(repeated.length, command.name).toBeLessThanOrEqual(multiple + 1);
      for (const option of Object.values(command.options ?? {})) {
        expect(option.description, command.name).not.toMatch(/se puede repetir/i);
      }
    }
  });

  it('los ejemplos no llevan "$1" entre comillas dobles: la terminal lo vaciaría', async () => {
    for (const command of await loadAllCommands()) {
      for (const example of command.examples ?? []) {
        expect(example, command.name).not.toMatch(/"[^"]*\$\d[^"]*"/);
      }
    }
    const replaceText = await loadCommand('mod replace-text');
    expect(renderCommandHelp(replaceText!)).toContain(`--replacement 'v2/$1'`);
  });

  it('la ayuda general anuncia "help" y "--version", y todo usa el mismo prefijo', async () => {
    const help = renderGlobalHelp(await loadAllCommands());
    expect(CLI).toBe('yarn boiled');
    expect(help).toContain(`${CLI} help [comando]`);
    expect(help).toContain(`${CLI} --version`);
  });

  it('--filter solo se anuncia en los comandos que lo usan', async () => {
    for (const command of await loadAllCommands()) {
      const creates = /^(new|demo) /.test(command.name);
      expect(renderCommandHelp(command).includes('--filter <glob>'), command.name).toBe(!creates);
    }
  });

  it('los comandos que analizan TypeScript no ofrecen --target package-json', async () => {
    for (const command of await loadAllCommands()) {
      const choices = command.options?.['target']?.choices;
      if (choices === undefined) continue;
      // Solo la búsqueda y el reemplazo de TEXTO tienen algo que hacer en un package.json.
      const textual = command.name === 'find text' || command.name === 'mod replace-text';
      expect(choices.includes('package-json'), command.name).toBe(textual);
    }
  });

  it('loadCommand carga solo el comando pedido', async () => {
    expect((await loadCommand('mod remove-import'))?.name).toBe('mod remove-import');
    expect(await loadCommand('no existe')).toBeUndefined();
  });
});
