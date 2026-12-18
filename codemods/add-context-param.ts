import type { Codemod } from '@boiled/cli';
import type { ArrowFunction, FunctionDeclaration, FunctionExpression, Node as TsNode } from 'ts-morph';

/**
 * Codemod "add-context-param": da a cada handler el segundo parámetro de AWS
 * (context) y registra el identificador de la petición al empezar.
 * Es el ejemplo 3 de docs/CODEMODS.md, explicado allí línea a línea.
 *
 * Probar:  yarn boiled mod run --script codemods/add-context-param.ts
 * Aplicar: yarn boiled mod run --script codemods/add-context-param.ts --write
 */

/** Las tres formas en que se puede escribir la función de un handler. */
type HandlerFunction = ArrowFunction | FunctionExpression | FunctionDeclaration;

const codemod: Codemod = ({ sourceFile, workspace, imports, tsMorph }) => {
  const { Node } = tsMorph;
  const handlerName = workspace.config.handlerExport;

  // Quita envoltorios hasta llegar a la función:
  // withLogging(withErrorHandling(async (event) => {...}))  →  async (event) => {...}
  const unwrap = (node: TsNode | undefined): HandlerFunction | undefined => {
    if (node === undefined) return undefined;
    if (Node.isArrowFunction(node) || Node.isFunctionExpression(node)) return node;
    if (Node.isCallExpression(node)) return unwrap(node.getArguments()[0]);
    return undefined;
  };

  // 1) Localiza el handler: "export function handler" o "export const handler = ...".
  const declaration = sourceFile.getVariableDeclaration(handlerName);
  const fn = sourceFile.getFunction(handlerName) ?? unwrap(declaration?.getInitializer());
  if (fn === undefined) {
    throw new Error(`no encuentro la función de "${handlerName}"`);
  }

  // 2) Idempotencia: si ya tiene dos parámetros, este archivo está hecho.
  const parameters = fn.getParameters();
  if (parameters.length >= 2) return;

  // 3) Casos que no sabemos resolver: se falla con un mensaje claro.
  //    Boiled no toca el archivo, sigue con los demás y termina con código 1.
  if (parameters.length === 0) {
    throw new Error('el handler no recibe el evento; añade los parámetros a mano');
  }
  if (declaration?.getTypeNode() !== undefined) {
    throw new Error('el handler tiene un tipo anotado (const handler: Tipo = …); cambia ese tipo a mano');
  }
  const body = fn.getBody();
  if (body === undefined || !Node.isBlock(body)) {
    throw new Error('el handler no tiene un cuerpo entre llaves');
  }

  // 4) Los cambios. "context?" es opcional para que las pruebas que llaman
  //    handler(event) sigan compilando.
  fn.addParameter({ name: 'context', type: 'Context', hasQuestionToken: true });
  body.insertStatements(0, `console.info('requestId', context?.awsRequestId);`);

  // 5) El import va AL FINAL: insertarlo invalida los nodos que teníamos
  //    guardados (fn, body…). true = "import type".
  imports.ensureNamedImport(sourceFile, 'aws-lambda', { name: 'Context', alias: undefined }, true);
};

export default codemod;
