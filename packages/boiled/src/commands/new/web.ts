// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'new web',
    summary: 'Crea una web de React + Vite.',
    usage: 'new web <nombre>',
    description:
      'Genera <websDir>/<nombre>/ con package.json, vite.config.ts, index.html y src/ (main.tsx, App.tsx y su prueba). Usa webTemplate de core.',
    positionals: [
      { name: 'nombre', description: 'Nombre de la web en kebab-case, p. ej. admin.' },
    ],
    examples: [
      'new web admin',
      'new web admin --write',
    ],
    writes: true,
    run() {
      throw new NotImplementedError('new web');
    },
  }),
];
