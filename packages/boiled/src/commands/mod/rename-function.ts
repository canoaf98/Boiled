// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError, targetOption } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'mod rename-function',
    summary: 'Renombra una función y todos sus usos.',
    usage: 'mod rename-function --from <nombre> --to <nombre> [--target <conjunto>]',
    description:
      'Renombra la declaración, sus llamadas y sus imports/exports con nombre en los archivos objetivo. Idempotente.',
    options: {
      from: { type: 'string', description: 'Nombre actual de la función.', required: true, valueName: 'nombre' },
      to: { type: 'string', description: 'Nombre nuevo.', required: true, valueName: 'nombre' },
      target: targetOption('sources'),
    },
    examples: [
      'mod rename-function --from jsonResponse --to json',
      `mod rename-function --from parse --to parseOrder --filter "order-*" --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod rename-function');
    },
  }),
];
