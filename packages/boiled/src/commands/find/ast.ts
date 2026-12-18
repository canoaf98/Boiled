// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError, targetOption } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'find function',
    summary: 'Busca dónde se declara una función.',
    usage: 'find function <nombre> [--target <conjunto>]',
    description:
      'Analiza el código con ts-morph (no es una búsqueda de texto) y muestra ruta:línea de cada resultado. Respeta --filter y --json.',
    positionals: [
      { name: 'nombre', description: 'Nombre exacto de la función (declaración o constante con función flecha).' },
    ],
    options: {
      target: targetOption('sources'),
    },
    examples: [
      'find function handler',
      'find function formatDate --json',
    ],
    writes: false,
    run() {
      throw new NotImplementedError('find function');
    },
  }),
  defineCommand({
    name: 'find import',
    summary: 'Busca qué archivos importan un módulo.',
    usage: 'find import <módulo> [--target <conjunto>]',
    description:
      'Analiza el código con ts-morph (no es una búsqueda de texto) y muestra ruta:línea de cada resultado. Respeta --filter y --json.',
    positionals: [
      { name: 'módulo', description: 'Módulo tal y como aparece en el import, p. ej. @boiled/shared.' },
    ],
    options: {
      target: targetOption('sources'),
    },
    examples: [
      'find import @boiled/shared',
      'find import aws-lambda --target handlers',
    ],
    writes: false,
    run() {
      throw new NotImplementedError('find import');
    },
  }),
  defineCommand({
    name: 'find call',
    summary: 'Busca dónde se llama a una función.',
    usage: 'find call <función> [--target <conjunto>]',
    description:
      'Analiza el código con ts-morph (no es una búsqueda de texto) y muestra ruta:línea de cada resultado. Respeta --filter y --json.',
    positionals: [
      { name: 'función', description: 'Nombre de la función llamada, p. ej. jsonResponse.' },
    ],
    options: {
      target: targetOption('sources'),
    },
    examples: [
      'find call jsonResponse',
      `find call withLogging --filter "user-*"`,
    ],
    writes: false,
    run() {
      throw new NotImplementedError('find call');
    },
  }),
  defineCommand({
    name: 'find export',
    summary: 'Busca qué archivos exportan un nombre.',
    usage: 'find export <nombre> [--target <conjunto>]',
    description:
      'Analiza el código con ts-morph (no es una búsqueda de texto) y muestra ruta:línea de cada resultado. Respeta --filter y --json.',
    positionals: [
      { name: 'nombre', description: 'Nombre exportado, p. ej. handler.' },
    ],
    options: {
      target: targetOption('sources'),
    },
    examples: [
      'find export handler',
      'find export App --target webs',
    ],
    writes: false,
    run() {
      throw new NotImplementedError('find export');
    },
  }),
];
