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

/** ¿El texto mezcla líneas terminadas en CRLF con líneas terminadas solo en LF? */
export function hasMixedEol(text: string): boolean {
  const crlf = text.split('\r\n').length - 1;
  const lf = text.split('\n').length - 1 - crlf;
  return crlf > 0 && lf > 0;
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

/** Marca de orden de bytes (BOM): un carácter invisible al principio de algunos archivos de Windows. */
export const BOM = '\uFEFF';

/**
 * Quita el BOM inicial, si lo hay. Hazlo antes de buscar o reemplazar: con
 * el BOM delante, `^import` no coincide con la primera línea. Al escribir,
 * el plan de cambios se lo devuelve al archivo que ya lo tenía.
 */
export function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}
