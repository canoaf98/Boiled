// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'new codemod',
    summary: 'Crea el esqueleto de un codemod propio con ts-morph.',
    usage: 'new codemod <nombre>',
    description:
      `Genera <codemodsDir>/<nombre>.ts, que exporta por defecto una función Codemod. Se ejecuta con "boiled mod run --script". Usa codemodTemplate de core.`,
    positionals: [
      { name: 'nombre', description: 'Nombre del codemod en kebab-case, p. ej. add-cors-headers.' },
    ],
    examples: [
      'new codemod add-cors-headers --write',
      'mod run --script codemods/add-cors-headers.ts',
    ],
    writes: true,
    run() {
      throw new NotImplementedError('new codemod');
    },
  }),
];
