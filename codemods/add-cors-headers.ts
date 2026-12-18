import type { Codemod } from '@boiled/cli';

/**
 * Codemod "add-cors-headers": añade la cabecera CORS a cada jsonResponse(estado, cuerpo).
 * Es el ejemplo 2 de docs/CODEMODS.md, explicado allí línea a línea.
 *
 * Probar:  yarn boiled mod run --script codemods/add-cors-headers.ts
 * Aplicar: yarn boiled mod run --script codemods/add-cors-headers.ts --write
 * Con otro origen que no sea "*":
 *   yarn boiled mod run --script codemods/add-cors-headers.ts --arg https://admin.example.com
 */
const HEADER = 'access-control-allow-origin';

const codemod: Codemod = ({ sourceFile, relPath, out, args, tsMorph }) => {
  const { SyntaxKind } = tsMorph;

  // El primer --arg es el origen permitido. Sin --arg, cualquiera ("*").
  const origin = args[0] ?? '*';
  // Se escapan \ y ' para que el valor no pueda romper la cadena ni colar código.
  const quoted = `'${origin.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  const headers = `{ '${HEADER}': ${quoted} }`;

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() !== 'jsonResponse') continue;

    const callArgs = call.getArguments();

    // jsonResponse(estado, cuerpo): falta el tercer argumento, se añade.
    if (callArgs.length === 2) {
      call.addArgument(headers);
      continue;
    }

    // Ya tiene cabeceras. Si son las nuestras, no hay nada que hacer (idempotencia).
    const third = callArgs[2];
    if (third !== undefined && third.getText().includes(HEADER)) continue;

    // Cabeceras escritas a mano: mejor avisar que adivinar cómo mezclarlas.
    const line = call.getStartLineNumber();
    out.warn(`Aviso: ${relPath(sourceFile)}:${line}: jsonResponse ya tiene cabeceras; añade "${HEADER}" a mano.`);
  }
};

export default codemod;
