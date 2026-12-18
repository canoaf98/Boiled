// STUB: la interfaz (nombre, uso, opciones) es definitiva; falta el cuerpo de `run`.
// Quien lo implemente solo cambia este archivo y añade su prueba al lado. Ver CONTRATO.md.
import { defineCommand, NotImplementedError } from '../../core/index.ts';

export const commands = [
  defineCommand({
    name: 'new component',
    summary: 'Crea un componente funcional de React con su prueba.',
    usage: `new component <Nombre> --web <web> [--props "a:string,b?:number"]`,
    description:
      'Genera <web>/<componentsDir>/<Nombre>/ con <Nombre>.tsx, <Nombre>.test.tsx e index.ts. Usa componentTemplate y parseProps de core.',
    positionals: [
      { name: 'Nombre', description: 'Nombre del componente en PascalCase, p. ej. UserCard.' },
    ],
    options: {
      web: { type: 'string', description: 'Web de destino (nombre de su carpeta).', required: true, valueName: 'web' },
      props: { type: 'string', description: 'Props separadas por comas: nombre:tipo; añade ? si es opcional.', valueName: 'lista' },
    },
    examples: [
      'new component UserCard --web admin',
      `new component UserCard --web admin --props "name:string,age?:number" --write`,
    ],
    writes: true,
    run() {
      throw new NotImplementedError('new component');
    },
  }),
];
