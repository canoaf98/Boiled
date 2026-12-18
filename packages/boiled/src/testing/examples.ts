// Comandos de EJEMPLO. No están registrados en el CLI: existen para que el
// código que enseña CONTRATO.md se compile y se pruebe (ver examples.test.ts).
// Cópialos como punto de partida para implementar un comando real.
import {
  assertIdentifier,
  assertKebabName,
  defineCommand,
  discoverLambdas,
  formatTable,
  lambdaTemplate,
  plural,
  readRootVersions,
  targetOption,
  targetsFromContext,
  UserError,
} from '../core/index.ts';
// ts-morph es pesado: se importa directamente, no desde core/index.ts.
import { openTsProject } from '../core/project.ts';

/** 1) Scaffolding: crea archivos nuevos a partir de una plantilla. */
export const exampleScaffold = defineCommand({
  name: 'example scaffold',
  summary: 'Ejemplo: crea una lambda.',
  usage: 'example scaffold <nombre>',
  positionals: [{ name: 'nombre', description: 'Nombre en kebab-case.' }],
  writes: true,
  run(ctx) {
    const name = ctx.args.positional(0);
    assertKebabName(name, 'lambda'); // Valida ANTES de tocar nada.

    const ws = ctx.workspace();
    const plan = ctx.plan();
    for (const file of lambdaTemplate(ws.config, name, readRootVersions(ws.root))) {
      plan.create(file.path, file.content); // Nunca sobrescribe sin --force.
    }
    return ctx.finish(plan); // Dry-run o escritura, según --write.
  },
});

/** 2) Codemod de texto: transforma el contenido de muchos archivos. */
export const exampleReplace = defineCommand({
  name: 'example replace',
  summary: 'Ejemplo: reemplaza un texto literal.',
  usage: 'example replace --from <txt> --to <txt> [--target <conjunto>]',
  options: {
    from: { type: 'string', description: 'Texto a buscar.', required: true, valueName: 'txt' },
    to: { type: 'string', description: 'Texto nuevo.', required: true, valueName: 'txt' },
    target: targetOption('handlers'),
  },
  writes: true,
  run(ctx) {
    const from = ctx.args.requireString('from');
    const to = ctx.args.requireString('to');

    const plan = ctx.plan();
    for (const file of targetsFromContext(ctx, 'handlers')) {
      // update lee a través del plan y conserva el fin de línea del archivo.
      plan.update(file, (text) => text.replaceAll(from, to));
    }
    return ctx.finish(plan);
  },
});

/** 3) Codemod con ts-morph: entiende el código, no solo el texto. */
export const exampleRenameExport = defineCommand({
  name: 'example rename-export',
  summary: 'Ejemplo: renombra la constante exportada de cada handler.',
  usage: 'example rename-export --to <nombre>',
  options: {
    to: { type: 'string', description: 'Nombre nuevo.', required: true, valueName: 'nombre' },
  },
  writes: true,
  run(ctx) {
    const to = ctx.args.requireString('to');
    assertIdentifier(to, 'constante');

    const ws = ctx.workspace();
    const plan = ctx.plan();
    const ts = openTsProject(plan, targetsFromContext(ctx, 'handlers'));
    for (const file of ts.sourceFiles) {
      // Si ya se llama así no se encuentra el nombre viejo: idempotente.
      file.getVariableDeclaration(ws.config.handlerExport)?.rename(to);
    }
    ts.stage(); // Pasa al plan solo los archivos que cambiaron.
    return ctx.finish(plan);
  },
});

/** 4) Solo lectura: texto para personas y datos para --json. */
export const exampleList = defineCommand({
  name: 'example list',
  summary: 'Ejemplo: lista las lambdas.',
  usage: 'example list',
  writes: false,
  run(ctx) {
    const lambdas = discoverLambdas(ctx.workspace(), { filter: ctx.common.filter });
    if (lambdas.length === 0) {
      throw new UserError('No hay ninguna lambda que coincida.', { hint: 'Revisa el valor de --filter.' });
    }
    ctx.out.print(formatTable(lambdas.map((lambda) => [lambda.name, lambda.handlerPath])));
    ctx.out.print(`\n${plural(lambdas.length, 'lambda')}.`);
    ctx.out.data(lambdas.map((lambda) => ({ name: lambda.name, handler: lambda.handlerPath })));
  },
});

export const commands = [exampleScaffold, exampleReplace, exampleRenameExport, exampleList];
