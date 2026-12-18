// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'mod wrap-handler',
    summary: 'Envuelve el handler de cada lambda con una función.',
    usage: 'mod wrap-handler --with <fn> --from <módulo>',
    description:
      `Convierte "export const handler = async (…) => {…}" en "export const handler = fn(async (…) => {…})" y añade el import. Si ya está envuelto con esa función no hace nada.`,
    options: {
      with: { type: 'string', description: 'Función envoltorio, p. ej. withLogging.', required: true, valueName: 'fn' },
      from: { type: 'string', description: 'Módulo que exporta el envoltorio, p. ej. @boiled/shared.', required: true, valueName: 'módulo' },
    },
    examples: [
      'mod wrap-handler --with withLogging --from @boiled/shared',
      `mod wrap-handler --with withErrorHandling --from @boiled/shared --filter "user-*" --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('mod wrap-handler');
    },
  }),
];
