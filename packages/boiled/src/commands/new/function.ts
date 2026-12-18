// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'new function',
    summary: 'Crea una función de Node con su prueba dentro de un paquete o lambda.',
    usage: 'new function <nombre> --in <paquete>',
    description:
      'Genera <nombre>.ts y <nombre>.test.ts dentro del paquete o lambda indicado (en src/ si es un paquete). Usa functionTemplate de core.',
    positionals: [
      { name: 'nombre', description: 'Nombre de la función en camelCase, p. ej. formatDate.' },
    ],
    options: {
      in: { type: 'string', description: 'Paquete o lambda de destino: nombre de carpeta, nombre de paquete o ruta.', required: true, valueName: 'paquete' },
    },
    examples: [
      'new function formatDate --in shared',
      'new function parseOrder --in user-create --write',
    ],
    writes: true,
    run() {
      throw new NotImplementedError('new function');
    },
  }),
];
