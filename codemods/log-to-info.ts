import type { Codemod } from '@boiled/cli';

/**
 * Codemod "log-to-info": cambia cada llamada console.log(...) por console.info(...).
 * Es el ejemplo 1 de docs/CODEMODS.md, explicado allí línea a línea.
 *
 * Probar:  yarn boiled mod run --script codemods/log-to-info.ts
 * Aplicar: yarn boiled mod run --script codemods/log-to-info.ts --write
 */
const codemod: Codemod = ({ sourceFile, relPath, out, tsMorph }) => {
  const { SyntaxKind } = tsMorph;

  // Todas las llamadas a función del archivo, estén donde estén.
  const calls = sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression);

  let changed = 0;
  for (const call of calls) {
    // En console.log('hola'), la "expresión" es lo que va antes del paréntesis.
    const callee = call.getExpression();
    if (callee.getText() !== 'console.log') continue;

    // Idempotente sin esfuerzo: tras el cambio ya no queda ningún console.log.
    callee.replaceWithText('console.info');
    changed += 1;
  }

  if (changed > 0) out.print(`${relPath(sourceFile)}: ${changed} console.log → console.info`);
};

export default codemod;
