/** ¿Usa el patrón sintaxis que solo existe en modo Unicode (`\p{Lu}`, `\u{1F600}`)? */
function needsUnicode(source: string): boolean {
  return /\\[pP]\{|\\u\{/.test(source);
}

/**
 * Compila una expresión regular del usuario en modo Unicode (`u`) siempre que
 * se pueda: así `\p{Lu}` o `\p{L}` significan "una mayúscula" o "una letra"
 * (con tildes y eñes), igual que en ripgrep. Sin `u`, JavaScript las toma por
 * texto literal y la búsqueda devuelve 0 resultados sin avisar.
 *
 * El modo `u` es más estricto (no admite escapes de adorno como `\-`): si el
 * patrón solo falla por eso, se compila sin `u`, como siempre. Lanza el
 * `SyntaxError` de JavaScript si la expresión no es válida.
 */
export function compileUserRegExp(source: string, flags: string): RegExp {
  if (flags.includes('u') || flags.includes('v')) return new RegExp(source, flags);
  try {
    return new RegExp(source, `${flags}u`);
  } catch (error) {
    // Si el patrón pide Unicode, el error del modo `u` es el que importa.
    if (needsUnicode(source)) throw error;
    return new RegExp(source, flags);
  }
}
