import { UsageError } from './errors.ts';

const WORD = /[A-Z]+(?![a-z])[0-9]*|[A-Z]?[a-z]+[0-9]*|[0-9]+/g;

/**
 * Parte un nombre en palabras en minúsculas, venga como venga escrito.
 *
 * @example
 * splitWords('getUserByID')  // ['get', 'user', 'by', 'id']
 * splitWords('user-profile') // ['user', 'profile']
 */
export function splitWords(name: string): string[] {
  return (name.match(WORD) ?? []).map((word) => word.toLowerCase());
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** `UserProfile` → `user-profile` */
export function toKebabCase(name: string): string {
  return splitWords(name).join('-');
}

/** `user-profile` → `userProfile` */
export function toCamelCase(name: string): string {
  return splitWords(name)
    .map((word, index) => (index === 0 ? word : capitalize(word)))
    .join('');
}

/** `user-profile` → `UserProfile` */
export function toPascalCase(name: string): string {
  return splitWords(name).map(capitalize).join('');
}

export function isKebabCase(name: string): boolean {
  return /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name);
}

export function isCamelCase(name: string): boolean {
  return /^[a-z][A-Za-z0-9]*$/.test(name);
}

export function isPascalCase(name: string): boolean {
  return /^[A-Z][A-Za-z0-9]*$/.test(name);
}

// Palabras que TypeScript no deja usar como nombre de función o variable.
const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with yield let static await implements interface package ' +
    'private protected public'
  ).split(' '),
);

/** ¿Sirve como identificador de TypeScript (nombre de función, variable…)? */
export function isIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !RESERVED.has(name);
}

/**
 * Comprobación mínima para cualquier nombre que acabe siendo un archivo o
 * directorio: no vacío, sin `..`, sin separadores de ruta ni caracteres raros.
 * `what` describe el dato para el mensaje ("lambda", "componente"…).
 */
export function assertSafeName(name: string, what: string): void {
  if (name.trim() === '') {
    throw new UsageError(`El nombre de ${what} no puede estar vacío.`);
  }
  if (name.includes('..') || /[\\/]/.test(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" no puede contener "..", "/" ni "\\".`,
      'Escribe solo el nombre, sin ruta.',
    );
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" solo puede tener letras, números, ".", "_" y "-", y debe empezar por letra o número.`,
    );
  }
}

function suggestion(candidate: string): string | undefined {
  return candidate === '' ? undefined : `Prueba con "${candidate}".`;
}

/** Exige kebab-case (`mi-lambda`). Se usa para lambdas, webs y paquetes. */
export function assertKebabName(name: string, what: string): void {
  assertSafeName(name, what);
  if (!isKebabCase(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" debe ir en kebab-case (minúsculas separadas por guiones).`,
      suggestion(toKebabCase(name)),
    );
  }
}

/** Exige PascalCase (`MiComponente`). Se usa para componentes de React. */
export function assertPascalName(name: string, what: string): void {
  assertSafeName(name, what);
  if (!isPascalCase(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" debe ir en PascalCase (cada palabra empieza en mayúscula).`,
      suggestion(toPascalCase(name)),
    );
  }
}

/** Exige camelCase (`miFuncion`) y que no sea palabra reservada. Se usa para funciones. */
export function assertCamelName(name: string, what: string): void {
  assertSafeName(name, what);
  if (!isCamelCase(name) || !isIdentifier(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" debe ir en camelCase y no ser una palabra reservada.`,
      suggestion(toCamelCase(name)),
    );
  }
}

/** Exige un identificador válido de TypeScript, sin imponer estilo. */
export function assertIdentifier(name: string, what: string): void {
  if (!isIdentifier(name)) {
    throw new UsageError(`"${name}" no es un nombre válido de ${what} en TypeScript.`);
  }
}
