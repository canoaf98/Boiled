// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../core/index.ts';

export const commands = [
  defineCommand({
    name: 'list',
    summary: 'Lista lambdas, webs, componentes o paquetes.',
    usage: 'list [lambdas|webs|components|packages]',
    description:
      'Sin argumento muestra un resumen de todo. Respeta --filter y --json.',
    positionals: [
      { name: 'qué', description: 'Qué listar. Si falta, se lista todo.', required: false, choices: ['lambdas', 'webs', 'components', 'packages'] },
    ],
    examples: [
      'list',
      `list lambdas --filter "user-*"`,
      'list components --json',
    ],
    writes: false,
    run() {
      throw new NotImplementedError('list');
    },
  }),
];
