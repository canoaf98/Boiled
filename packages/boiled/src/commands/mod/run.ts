// Ejecuta un codemod propio (ver `boiled new codemod`) sobre los archivos objetivo.
import path from 'node:path';
import {
  CLI,
  CODE_TARGET_KINDS,
  type CodemodApi,
  defineCommand,
  fileExists,
  loadCodemod,
  plural,
  targetOption,
  targetsFromContext,
  toPosix,
  UserError,
} from '../../core/index.ts';
import * as imports from '../../core/imports.ts';
import { openTsProject, tsMorph } from '../../core/project.ts';

/** Lo que recibe el codemod en cada llamada (una por archivo). Es el `CodemodApi` de core. */
export type CodemodRunApi = CodemodApi;

/** Un fallo del codemod en un archivo concreto. */
export interface CodemodFailure {
  file: string;
  message: string;
}

export const commands = [
  defineCommand({
    name: 'mod run',
    summary: 'Ejecuta un codemod propio escrito con ts-morph.',
    usage: 'mod run --script <archivo.ts> [--target <conjunto>] [--arg <valor>]...',
    description:
      'Carga el script (su export default es una función Codemod) y lo llama una vez por archivo objetivo, ya abierto con ts-morph. ' +
      'Después muestra el diff o, con --write, escribe. Si el script falla en un archivo, se avisa, ese archivo no se toca y se sigue con el resto ' +
      '(el comando termina con código 1). La ruta del script es relativa al directorio actual o a la raíz. ' +
      'Cada --arg llega al script en "args".',
    options: {
      script: { type: 'string', description: 'Ruta del script de codemod.', required: true, valueName: 'archivo' },
      arg: {
        type: 'string',
        multiple: true,
        description: 'Valor que se pasa al script (en "args").',
        valueName: 'valor',
      },
      target: targetOption('handlers', CODE_TARGET_KINDS),
    },
    examples: [
      'mod run --script codemods/add-cors-headers.ts',
      `mod run --script codemods/add-cors-headers.ts --filter "user-*" --write`,
      'mod run --script codemods/set-timeout.ts --target tests --arg 30',
    ],
    writes: true,
    async run(ctx) {
      const script = ctx.args.requireString('script');
      const args = ctx.args.list('arg');
      const ws = ctx.workspace();

      // La ruta vale desde donde estés o desde la raíz del monorepo.
      const fromCwd = path.resolve(ctx.cwd, script);
      const fromRoot = path.resolve(ws.root, script);
      const scriptPath = !fileExists(fromCwd) && fileExists(fromRoot) ? fromRoot : fromCwd;
      if (!fileExists(scriptPath)) {
        // El mensaje enseña la ruta tal y como la escribió el usuario, no la absoluta.
        throw new UserError(`No existe el script de codemod "${toPosix(script)}".`, {
          hint: `La ruta es relativa al directorio actual o a la raíz. Crea uno con: ${CLI} new codemod <nombre>`,
        });
      }
      const codemod = await loadCodemod(scriptPath, ctx.cwd);

      const files = targetsFromContext(ctx, 'handlers');
      if (files.length === 0) {
        throw new UserError('No hay ningún archivo objetivo que coincida.', {
          hint: 'Revisa --target y --filter.',
        });
      }

      const plan = ctx.plan();
      const ts = openTsProject(plan, files);
      const errors: CodemodFailure[] = [];

      for (const sourceFile of ts.sourceFiles) {
        const file = ts.relPath(sourceFile);
        const original = sourceFile.getFullText();
        const api: CodemodRunApi = {
          project: ts.project,
          sourceFiles: [sourceFile],
          sourceFile,
          relPath: ts.relPath,
          workspace: ws,
          plan,
          out: ctx.out,
          tsMorph,
          imports,
          args,
        };
        try {
          await codemod(api);
        } catch (error) {
          errors.push({ file, message: error instanceof Error ? error.message : String(error) });
          // Un archivo a medio transformar no se escribe: vuelve a su texto original.
          if (sourceFile.getFullText() !== original) sourceFile.replaceWithText(original);
        }
      }

      ts.stage(); // Pasa al plan solo los archivos que cambiaron.

      for (const failure of errors) ctx.out.error(`Error en ${failure.file}: ${failure.message}`);
      if (errors.length > 0) {
        ctx.out.error(
          `El codemod falló en ${plural(errors.length, 'archivo')} de ${files.length}; esos no se tocan.`,
        );
      }

      const code = ctx.finish(plan, { extra: { errors } });
      return errors.length > 0 ? 1 : code;
    },
  }),
];
