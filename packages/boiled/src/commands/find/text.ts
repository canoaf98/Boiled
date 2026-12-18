// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError, targetOption } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'find text',
    summary: 'Busca texto con una expresión regular.',
    usage: 'find text <regex> [--ignore-case] [--target <conjunto>]',
    description:
      'Busca línea a línea en los archivos objetivo y muestra ruta:línea:columna y la línea. Respeta --filter y --json.',
    positionals: [
      { name: 'regex', description: 'Expresión regular de JavaScript (sin las barras).' },
    ],
    options: {
      'ignore-case': { type: 'boolean', description: 'No distingue mayúsculas de minúsculas.', short: 'i' },
      target: targetOption('sources'),
    },
    examples: [
      `find text "TODO|FIXME"`,
      `find text "console\\.log" --filter "user-*" --json`,
    ],
    writes: false,
    run() {
      throw new NotImplementedError('find text');
    },
  }),
];
