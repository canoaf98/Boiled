/** Fin de línea: LF (Unix) o CRLF (Windows). */
export type Eol = '\n' | '\r\n';

/**
 * Detecta el fin de línea dominante de un texto.
 * Si el texto no tiene saltos de línea devuelve `fallback`.
 */
export function detectEol(text: string, fallback: Eol = '\n'): Eol {
  const crlf = text.split('\r\n').length - 1;
  const lf = text.split('\n').length - 1 - crlf;
  if (crlf === 0 && lf === 0) return fallback;
  return crlf > lf ? '\r\n' : '\n';
}

/** Reescribe todos los saltos de línea del texto con el `eol` indicado. */
export function setEol(text: string, eol: Eol): string {
  const lf = text.replace(/\r\n?/g, '\n');
  return eol === '\n' ? lf : lf.replaceAll('\n', '\r\n');
}

/** Atajo: deja el texto con saltos LF. Útil antes de comparar o parsear. */
export function toLf(text: string): string {
  return setEol(text, '\n');
}
