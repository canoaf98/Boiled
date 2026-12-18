import { COMMON_OPTIONS, type OptionSpec, type PositionalSpec } from './args.ts';
import type { CommandDef } from './command.ts';
import { formatTable } from './output.ts';

/**
 * Cómo se invoca el CLI en un clon limpio. La ayuda, los errores y las pistas
 * usan SIEMPRE este prefijo, para que cualquier comando sugerido se pueda copiar.
 */
export const CLI = 'yarn boiled';

/**
 * ¿Usa el comando `--filter`? Los que crean cosas por nombre (`new …`,
 * `demo …`) no tienen objetivos que acotar: lo ignoran y el CLI avisa.
 */
export function usesFilter(command: Pick<CommandDef, 'name'>): boolean {
  return !/^(new|demo) /.test(command.name);
}

/** Descripción de cada grupo de comandos, para la ayuda. */
export const GROUPS: Readonly<Record<string, string>> = {
  new: 'Crea código nuevo a partir de plantillas (scaffolding).',
  list: 'Lista lo que hay en el monorepo.',
  find: 'Busca en el código, por texto o por estructura.',
  mod: 'Cambios en masa (codemods) sobre muchos archivos a la vez.',
  demo: 'Genera un monorepo de ejemplo para practicar.',
};

function indent(text: string, spaces = 2): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => (line === '' ? line : pad + line))
    .join('\n');
}

function optionLabel(name: string, option: OptionSpec): string {
  const short = option.short === undefined ? '' : `-${option.short}, `;
  const value = option.type === 'string' ? ` <${option.valueName ?? 'valor'}>` : '';
  return `${short}--${name}${value}`;
}

function positionalLabel(positional: PositionalSpec): string {
  const name = positional.variadic === true ? `${positional.name}...` : positional.name;
  return positional.required === false ? `[${name}]` : `<${name}>`;
}

function optionNotes(option: OptionSpec): string {
  const notes: string[] = [];
  if (option.required === true) notes.push('obligatoria');
  if (option.multiple === true) notes.push('se puede repetir');
  if (option.choices !== undefined) notes.push(`valores: ${option.choices.join(', ')}`);
  if (option.default !== undefined) notes.push(`por defecto: ${String(option.default)}`);
  return notes.length === 0 ? '' : ` (${notes.join('; ')})`;
}

function optionsTable(options: Readonly<Record<string, OptionSpec>>): string {
  return formatTable(
    Object.entries(options).map(([name, option]) => [
      optionLabel(name, option),
      option.description + optionNotes(option),
    ]),
  );
}

function commonOptionsFor(command: CommandDef | undefined): Record<string, OptionSpec> {
  const common: Record<string, OptionSpec> = { ...COMMON_OPTIONS };
  if (command !== undefined && !usesFilter(command)) delete common['filter'];
  if (command !== undefined && !command.writes) {
    delete common['write'];
    delete common['force'];
    delete common['summary'];
  }
  return common;
}

/** Primer segmento del nombre: el grupo de `new lambda` es `new`. */
export function groupOf(command: CommandDef): string {
  return command.name.split(' ')[0] ?? command.name;
}

/** Ayuda de `boiled --help`. */
export function renderGlobalHelp(commands: readonly CommandDef[]): string {
  const groups = [...new Set(commands.map(groupOf))];
  const sections = groups.map((group) => {
    const rows = commands
      .filter((command) => groupOf(command) === group)
      .map((command) => [command.name, command.summary]);
    return `${group} — ${GROUPS[group] ?? ''}\n${indent(formatTable(rows))}`;
  });

  return [
    'Boiled: scaffolding, búsqueda y cambios en masa para tu monorepo.',
    '',
    'Uso:',
    `  ${CLI} <comando> [argumentos] [opciones]`,
    `  ${CLI} help [comando]      La ayuda de un grupo o de un comando (igual que --help).`,
    `  ${CLI} --version           La versión de Boiled (también -v).`,
    '',
    'Comandos:',
    indent(sections.join('\n\n')),
    '',
    'Opciones comunes:',
    indent(optionsTable(COMMON_OPTIONS)),
    '',
    'Recuerda: los comandos que escriben solo SIMULAN el cambio (dry-run) hasta que añades --write.',
    `Más ayuda: ${CLI} <grupo> --help   o   ${CLI} <comando> --help`,
  ].join('\n');
}

/** Ayuda de `boiled <grupo> --help`. */
export function renderGroupHelp(group: string, commands: readonly CommandDef[]): string {
  const own = commands.filter((command) => groupOf(command) === group);
  return [
    `boiled ${group} — ${GROUPS[group] ?? ''}`,
    '',
    'Comandos:',
    indent(formatTable(own.map((command) => [command.name, command.summary]))),
    '',
    `Más ayuda: ${CLI} ${own[0]?.name ?? group} --help`,
  ].join('\n');
}

/** Ayuda de `boiled <comando> --help`. */
export function renderCommandHelp(command: CommandDef): string {
  const lines: string[] = [`boiled ${command.name} — ${command.summary}`, '', 'Uso:', `  ${CLI} ${command.usage}`];
  if (command.description !== undefined) lines.push('', command.description);

  const positionals = command.positionals ?? [];
  if (positionals.length > 0) {
    lines.push('', 'Argumentos:');
    lines.push(
      indent(
        formatTable(
          positionals.map((positional) => [
            positionalLabel(positional),
            positional.description +
              (positional.variadic === true ? ' (se pueden escribir varios)' : '') +
              (positional.choices === undefined ? '' : ` (valores: ${positional.choices.join(', ')})`),
          ]),
        ),
      ),
    );
  }
  const options = command.options ?? {};
  if (Object.keys(options).length > 0) {
    lines.push('', 'Opciones:', indent(optionsTable(options)));
  }
  lines.push('', 'Opciones comunes:', indent(optionsTable(commonOptionsFor(command))));

  const examples = command.examples ?? [];
  if (examples.length > 0) {
    lines.push('', 'Ejemplos:', indent(examples.map((example) => `${CLI} ${example}`).join('\n')));
  }
  if (command.writes) {
    lines.push('', 'Este comando solo simula el cambio (dry-run) hasta que añades --write.');
  }
  return lines.join('\n');
}
