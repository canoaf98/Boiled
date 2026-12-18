// PLANTILLA de `boiled new codemod`. Este archivo es código real: se compila
// y se prueba (codemod.test.ts) para que lo generado funcione siempre.
// Al generar se quita esta cabecera y se sustituyen "example-codemod",
// "codemods" y "@boiled/cli" por los valores del monorepo.
// --- aquí empieza lo que se copia ---
import type { Codemod } from '@boiled/cli';

/**
 * Codemod "example-codemod".
 *
 * Probar (no escribe nada, solo enseña el diff):
 *   yarn boiled mod run --script codemods/example-codemod.ts
 * Aplicar:
 *   yarn boiled mod run --script codemods/example-codemod.ts --write
 * Acotar a unas pocas lambdas:
 *   yarn boiled mod run --script codemods/example-codemod.ts --filter "user-*"
 * Elegir otros archivos (por defecto, el handler de cada lambda):
 *   yarn boiled mod run --script codemods/example-codemod.ts --target tests
 *
 * Cómo funciona:
 * - Boiled abre cada archivo objetivo con ts-morph y llama a esta función
 *   UNA VEZ POR ARCHIVO: `sourceFiles` trae el archivo que toca. Si la función
 *   falla con uno, se avisa y se sigue con los demás.
 * - Tú modificas el archivo EN MEMORIA. No guardes nada: Boiled calcula el
 *   diff, respeta el dry-run y escribe solo con --write.
 * - Hazlo idempotente: comprueba si el cambio ya está hecho antes de hacerlo,
 *   para que ejecutarlo dos veces no cambie nada la segunda.
 *
 * Qué recibes:
 * - sourceFiles: los archivos de ts-morph (https://ts-morph.com).
 * - relPath(file): su ruta relativa a la raíz, para los mensajes.
 * - workspace: la raíz y la configuración (boiled.config.json).
 * - out: out.print(...) para informar y out.warn(...) para avisar.
 * - tsMorph: el módulo ts-morph entero (tsMorph.SyntaxKind, tsMorph.Node…).
 * - project y plan: para casos avanzados (otros archivos, JSON…).
 */
const codemod: Codemod = ({ sourceFiles, relPath, workspace, out }) => {
  // Nombre con el que cada lambda exporta su handler (normalmente "handler").
  const handlerName = workspace.config.handlerExport;

  for (const file of sourceFiles) {
    // EJEMPLO: documenta el handler que todavía no tiene comentario JSDoc.
    // Cámbialo por tu transformación.

    // 1) Busca lo que quieres cambiar. El handler puede ser una constante
    //    (export const handler = ...) o una función (export function handler).
    const handler = file.getVariableStatement(handlerName) ?? file.getFunction(handlerName);
    if (handler === undefined) continue; // Este archivo no tiene handler.

    // 2) Idempotencia: si ya está documentado, no se toca.
    if (handler.getJsDocs().length > 0) continue;

    // 3) Haz el cambio en memoria.
    handler.addJsDoc({ description: 'TODO: describe qué hace esta lambda.' });
    out.print(`${relPath(file)}: handler documentado`);
  }
};

export default codemod;
