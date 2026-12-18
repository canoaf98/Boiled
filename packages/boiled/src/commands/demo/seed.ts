// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'demo seed',
    summary: 'Genera muchas lambdas de ejemplo para practicar cambios en masa.',
    usage: 'demo seed [--count <n>] [--dir <dir>]',
    description:
      'Crea <n> lambdas con nombres variados usando lambdaTemplate. Con --dir genera un monorepo nuevo y completo en ese directorio; sin él, las añade al monorepo actual. Las que ya existen se omiten.',
    options: {
      count: { type: 'string', description: 'Cuántas lambdas generar.', valueName: 'n', default: '150' },
      dir: { type: 'string', description: 'Directorio donde crear un monorepo de demostración nuevo.', valueName: 'dir' },
    },
    examples: [
      'demo seed --count 150',
      'demo seed --count 20 --dir ../boiled-demo --write',
    ],
    writes: true,
    run() {
      throw new NotImplementedError('demo seed');
    },
  }),
];
