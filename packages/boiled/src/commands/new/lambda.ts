// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'new lambda',
    summary: 'Crea una lambda con su handler y sus pruebas.',
    usage: 'new lambda <nombre>',
    description:
      `Genera <lambdasDir>/<nombre>/ con index.ts (exporta "handler"), index.test.ts, package.json y tsconfig.json. Usa lambdaTemplate de core.`,
    positionals: [
      { name: 'nombre', description: 'Nombre de la lambda en kebab-case, p. ej. user-create.' },
    ],
    examples: [
      'new lambda user-create',
      'new lambda user-create --write',
    ],
    writes: true,
    run() {
      throw new NotImplementedError('new lambda');
    },
  }),
];
