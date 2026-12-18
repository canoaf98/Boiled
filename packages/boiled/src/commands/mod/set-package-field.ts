// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'mod set-package-field',
    summary: 'Fija un campo en el package.json de cada lambda, web y paquete.',
    usage: 'mod set-package-field --path <ruta.del.campo> --value <valor>',
    description:
      `La ruta usa puntos: scripts.build. El valor se interpreta como JSON si es válido (true, 3, {"a":1}) y si no como texto. Conserva la sangría del archivo.`,
    options: {
      path: { type: 'string', description: 'Ruta del campo separada por puntos.', required: true, valueName: 'ruta' },
      value: { type: 'string', description: 'Valor nuevo.', required: true, valueName: 'valor' },
    },
    examples: [
      `mod set-package-field --path scripts.build --value "tsc"`,
      `mod set-package-field --path engines.node --value ">=22" --filter "lambdas/*" --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod set-package-field');
    },
  }),
];
