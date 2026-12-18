// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError, targetOption } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'mod replace-text',
    summary: 'Reemplaza texto con una expresión regular en muchos archivos.',
    usage: 'mod replace-text --pattern <regex> --replacement <txt> [--ignore-case] [--target <conjunto>]',
    description:
      `Aplica String.replace con la bandera global; el reemplazo admite $1, $2… Si un valor empieza por "-", escríbelo con "=": --replacement=-1.`,
    options: {
      pattern: { type: 'string', description: 'Expresión regular de JavaScript (sin las barras).', required: true, valueName: 'regex' },
      replacement: { type: 'string', description: 'Texto de reemplazo.', required: true, valueName: 'txt' },
      'ignore-case': { type: 'boolean', description: 'No distingue mayúsculas de minúsculas.', short: 'i' },
      target: targetOption('sources'),
    },
    examples: [
      `mod replace-text --pattern "Hola" --replacement "Buenas"`,
      `mod replace-text --pattern "v1/(\\w+)" --replacement "v2/$1" --target handlers --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod replace-text');
    },
  }),
];
