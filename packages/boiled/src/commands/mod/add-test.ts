// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'mod add-test',
    summary: 'Añade un it(...) al index.test.ts de cada lambda.',
    usage: `mod add-test --name "<título>" [--body "<código>"]`,
    description:
      'Añade la prueba al final del primer describe de cada archivo de pruebas. Si ya existe un it con ese título no hace nada.',
    options: {
      name: { type: 'string', description: 'Título de la prueba.', required: true, valueName: 'título' },
      body: { type: 'string', description: 'Código del cuerpo de la prueba. Por defecto, un TODO.', valueName: 'código' },
    },
    examples: [
      `mod add-test --name "responde 400 sin cuerpo"`,
      `mod add-test --name "tiene cabecera JSON" --body "expect(true).toBe(true);" --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod add-test');
    },
  }),
];
