// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError, targetOption } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'mod add-import',
    summary: 'Añade un import a cada archivo objetivo.',
    usage: 'mod add-import --module <módulo> [--named <a,b>] [--default <nombre>] [--type-only] [--target <conjunto>]',
    description:
      'Si el archivo ya importa del módulo, completa ese import en lugar de duplicarlo. Idempotente.',
    options: {
      module: { type: 'string', description: 'Módulo del que se importa, p. ej. @boiled/shared.', required: true, valueName: 'módulo' },
      named: { type: 'string', description: 'Nombres a importar entre llaves; separados por comas o repitiendo la opción.', multiple: true, valueName: 'nombres' },
      default: { type: 'string', description: 'Nombre del import por defecto.', valueName: 'nombre' },
      'type-only': { type: 'boolean', description: `Genera "import type".` },
      target: targetOption('handlers'),
    },
    examples: [
      'mod add-import --module @boiled/shared --named withLogging',
      'mod add-import --module aws-lambda --named Context --type-only --write',
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod add-import');
    },
  }),
  defineCommand({
    name: 'mod remove-import',
    summary: 'Quita un import (o algunos de sus nombres) de cada archivo objetivo.',
    usage: 'mod remove-import --module <módulo> [--named <a,b>] [--target <conjunto>]',
    description:
      'Sin --named quita el import completo del módulo. Con --named quita solo esos nombres y borra el import si se queda vacío. Idempotente.',
    options: {
      module: { type: 'string', description: 'Módulo cuyo import se quita.', required: true, valueName: 'módulo' },
      named: { type: 'string', description: 'Nombres a quitar; separados por comas o repitiendo la opción.', multiple: true, valueName: 'nombres' },
      target: targetOption('handlers'),
    },
    examples: [
      'mod remove-import --module lodash',
      'mod remove-import --module @boiled/shared --named errorResponse --write',
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod remove-import');
    },
  }),
  defineCommand({
    name: 'mod replace-import',
    summary: 'Cambia el módulo del que se importa.',
    usage: 'mod replace-import --from <módulo> --to <módulo> [--target <conjunto>]',
    description:
      'Reescribe el módulo de los imports (y reexports) que coinciden exactamente con --from. Idempotente.',
    options: {
      from: { type: 'string', description: 'Módulo actual.', required: true, valueName: 'módulo' },
      to: { type: 'string', description: 'Módulo nuevo.', required: true, valueName: 'módulo' },
      target: targetOption('sources'),
    },
    examples: [
      'mod replace-import --from @old/shared --to @boiled/shared',
      `mod replace-import --from ./utils.ts --to ./helpers.ts --filter "user-*" --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod replace-import');
    },
  }),
];
