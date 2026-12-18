// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError, targetOption } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'mod run',
    summary: 'Ejecuta un codemod propio escrito con ts-morph.',
    usage: 'mod run --script <archivo.ts> [--target <conjunto>]',
    description:
      'Carga el script con loadCodemod, le pasa los archivos objetivo abiertos con ts-morph y muestra o aplica lo que cambie.',
    options: {
      script: { type: 'string', description: 'Ruta del script de codemod.', required: true, valueName: 'archivo' },
      target: targetOption('handlers'),
    },
    examples: [
      'mod run --script codemods/add-cors-headers.ts',
      `mod run --script codemods/add-cors-headers.ts --filter "user-*" --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod run');
    },
  }),
];
