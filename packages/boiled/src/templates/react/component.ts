// Piezas de `boiled new component` que no dependen del CLI: validar --props,
// validar --dir y añadir el export al barril de componentes.
import { parseProps, type PropSpec, toPosix, UsageError } from '../../core/index.ts';

const PROPS_HINT = 'Formato: nombre:tipo separadas por comas, p. ej. --props "titulo:string,contador?:number".';

// React se queda con estas dos: nunca llegan al componente como props.
const RESERVED_PROPS = new Set(['key', 'ref']);

const OPENING = '<({[';
const CLOSING = '>)}]';

/** Comprueba que los paréntesis, llaves, corchetes y `<>` de los tipos estén bien cerrados. */
function assertBalanced(text: string): void {
  const stack: string[] = [];
  let previous = '';
  for (const char of text) {
    if (OPENING.includes(char)) {
      stack.push(char);
    } else if (CLOSING.includes(char) && !(char === '>' && previous === '=')) {
      // `=>` es la flecha de una función, no cierra nada.
      const open = stack.pop();
      if (open === undefined || OPENING.indexOf(open) !== CLOSING.indexOf(char)) {
        throw new UsageError(`En --props hay un "${char}" que no cierra nada: "${text}".`, PROPS_HINT);
      }
    }
    previous = char;
  }
  const open = stack.at(-1);
  if (open !== undefined) {
    throw new UsageError(`En --props falta cerrar un "${open}": "${text}".`, PROPS_HINT);
  }
}

/**
 * Parsea `--props` con `parseProps` de core y añade comprobaciones que dan
 * errores más claros: símbolos sin cerrar, comas de más y props reservadas.
 *
 * @example
 * parseComponentProps('titulo:string,contador?:number')
 * // [{ name: 'titulo', type: 'string', optional: false }, { name: 'contador', type: 'number', optional: true }]
 */
export function parseComponentProps(text: string | undefined): PropSpec[] {
  if (text === undefined) return [];
  if (text.trim() === '') {
    throw new UsageError('--props está vacío.', `${PROPS_HINT} Si el componente no lleva props, quita la opción.`);
  }
  assertBalanced(text);
  if (/^\s*,|,\s*$|,\s*,/.test(text)) {
    throw new UsageError(`En --props sobra una coma: "${text}".`, PROPS_HINT);
  }
  const props = parseProps(text);
  for (const prop of props) {
    if (RESERVED_PROPS.has(prop.name)) {
      throw new UsageError(
        `La prop "${prop.name}" está reservada por React y no llega al componente.`,
        'Usa otro nombre, p. ej. "id".',
      );
    }
  }
  return props;
}

/**
 * Valida el valor de `--dir` (carpeta de componentes dentro de la web) y lo
 * devuelve normalizado: con `/`, sin `./` inicial ni `/` final.
 */
export function normalizeComponentsDir(dir: string): string {
  const clean = toPosix(dir.trim()).replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  const segments = clean.split('/');
  const absolute = clean.startsWith('/') || /^[A-Za-z]:/.test(clean);
  if (clean === '' || absolute || segments.some((segment) => !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(segment) || segment.includes('..'))) {
    throw new UsageError(
      `--dir "${dir}" no es válido: debe ser una ruta relativa dentro de la web, sin "..".`,
      'Ejemplo: --dir src/components',
    );
  }
  return segments.join('/');
}

// El barril de componentes vive en core (lo comparten `new web`, `demo seed` y las pruebas).
export { addComponentExport as addBarrelExport, hasComponentExport as barrelExports } from '../../core/index.ts';
