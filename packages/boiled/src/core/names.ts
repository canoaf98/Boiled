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
// `arguments` y `eval` no son palabras clave, pero en un módulo (modo
// estricto) tampoco valen como nombre de variable ni de parámetro.
const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends ' +
    'false finally for function if import in instanceof new null return super switch this throw ' +
    'true try typeof var void while with yield let static await implements interface package ' +
    'private protected public arguments eval'
  ).split(' '),
);

/** ¿Sirve como identificador de TypeScript (nombre de función, variable…)? */
export function isIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !RESERVED.has(name);
}

// Nombres de dispositivo de Windows: no valen como archivo ni como carpeta,
// ni en mayúsculas ni con extensión (`con`, `NUL.txt`, `com1`…).
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** ¿Es un nombre de dispositivo reservado de Windows (`con`, `nul`, `Aux.ts`…)? */
export function isWindowsReservedName(name: string): boolean {
  // Windows ignora lo que va detrás del primer punto: `nul.txt` sigue siendo `nul`.
  return WINDOWS_DEVICE.test(name.split('.')[0] ?? '');
}

// Carpetas que Boiled, git y vitest ignoran: una lambda o web con ese nombre
// se crearía, pero `find`, `mod` y las pruebas no la verían.
const IGNORED_DIR_NAMES: ReadonlySet<string> = new Set(['node_modules', 'dist', 'build', 'coverage']);

/**
 * Comprobación mínima para cualquier nombre que acabe siendo un archivo o
 * directorio: no vacío, sin `..`, sin separadores de ruta ni caracteres raros,
 * y que no sea un nombre de dispositivo de Windows ni termine en punto.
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
  if (name.endsWith('.')) {
    throw new UsageError(
      `El nombre de ${what} "${name}" no puede terminar en punto: Windows no sabe crear ese archivo.`,
    );
  }
  if (isWindowsReservedName(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" está reservado por Windows (con, prn, aux, nul, com1…, lpt1…) y no vale como archivo ni como carpeta.`,
      `Elige otro nombre, p. ej. "${name.split('.')[0] ?? name}2".`,
    );
  }
}

/**
 * Pista con un nombre alternativo. Solo se propone si el candidato es válido
 * de verdad y distinto del original: sugerir otro nombre inválido no ayuda.
 */
function suggestion(original: string, candidate: string, isValid: (name: string) => boolean): string | undefined {
  if (candidate !== original && isValid(candidate)) return `Prueba con "${candidate}".`;
  if (!/^[A-Za-z]/.test(original)) return 'El nombre debe empezar por una letra.';
  return undefined;
}

/** Exige kebab-case (`mi-codemod`). Para lambdas y webs usa `assertUnitName`. */
export function assertKebabName(name: string, what: string): void {
  assertSafeName(name, what);
  if (!isKebabCase(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" debe ir en kebab-case (minúsculas separadas por guiones).`,
      suggestion(name, toKebabCase(name), isKebabCase),
    );
  }
}

/**
 * Nombre de una lambda, web o paquete (su carpeta): kebab-case y que no sea
 * una carpeta ignorada (`dist`, `build`, `coverage`, `node_modules`).
 */
export function assertUnitName(name: string, what: string): void {
  assertKebabName(name, what);
  if (IGNORED_DIR_NAMES.has(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" está reservado: las carpetas "${name}" se ignoran al buscar, al modificar y al ejecutar las pruebas.`,
      `Elige otro nombre, p. ej. "${name}-api".`,
    );
  }
}

/** Exige PascalCase (`MiComponente`). Se usa para componentes de React. */
export function assertPascalName(name: string, what: string): void {
  assertSafeName(name, what);
  if (!isPascalCase(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" debe ir en PascalCase (cada palabra empieza en mayúscula).`,
      suggestion(name, toPascalCase(name), (candidate) => isPascalCase(candidate) && !isWindowsReservedName(candidate)),
    );
  }
}

/** Exige camelCase (`miFuncion`) y que no sea palabra reservada. Se usa para funciones. */
export function assertCamelName(name: string, what: string): void {
  assertSafeName(name, what);
  if (!isCamelCase(name) || !isIdentifier(name)) {
    throw new UsageError(
      `El nombre de ${what} "${name}" debe ir en camelCase y no ser una palabra reservada.`,
      suggestion(name, toCamelCase(name), (candidate) => isCamelCase(candidate) && isIdentifier(candidate) && !isWindowsReservedName(candidate)),
    );
  }
}

/** Exige un identificador válido de TypeScript, sin imponer estilo. */
export function assertIdentifier(name: string, what: string): void {
  if (!isIdentifier(name)) {
    throw new UsageError(`"${name}" no es un nombre válido de ${what} en TypeScript.`);
  }
}
