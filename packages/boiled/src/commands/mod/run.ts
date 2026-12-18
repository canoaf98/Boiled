// Ejecuta un codemod propio (ver `boiled new codemod`) sobre los archivos objetivo.
import fs from 'node:fs';
import path from 'node:path';
import {
  CLI,
  CODE_TARGET_KINDS,
  type CodemodApi,
  defineCommand,
  fileExists,
  loadScript,
  plural,
  targetOption,
  targetsFromContext,
  toPosix,
  UserError,
} from '../../core/index.ts';
import * as imports from '../../core/imports.ts';
import { openTsProject, tsMorph } from '../../core/project.ts';
import { quoteArg, runReplica } from '../../core/replicate/run.ts';

/** Lo que recibe el codemod en cada llamada (una por archivo). Es el `CodemodApi` de core. */
export type CodemodRunApi = CodemodApi;

/** Un fallo del codemod en un archivo concreto. */
export interface CodemodFailure {
  file: string;
  message: string;
}

/** Qué archivo ejecuta `--script`, y si había otro candidato distinto con la misma ruta. */
export interface ResolvedScript {
  /** Ruta absoluta del script elegido (exista o no). */
  path: string;
  /** De dónde sale: de la raíz del monorepo o del directorio actual. */
  from: 'root' | 'cwd';
  /** El otro candidato, solo si existe y su contenido es DISTINTO al elegido. */
  shadowed: string | undefined;
}

function sameContent(a: string, b: string): boolean {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

/**
 * Decide qué archivo es `--script <script>`. La misma ruta relativa puede existir en dos sitios
 * (el directorio actual y la raíz del monorepo); ejecutar el que no es escribe un cambio distinto
 * del que se revisó, así que el orden es fijo y el choque se avisa:
 * - ruta absoluta, o que empieza por "./" o "../": se toma tal cual, desde el directorio actual;
 * - con `--root` explícito: primero la raíz (el script va con el monorepo sobre el que se trabaja), luego el directorio actual;
 * - sin `--root`: primero el directorio actual, luego la raíz.
 */
export function resolveScriptPath(script: string, options: { cwd: string; root: string; explicitRoot: boolean }): ResolvedScript {
  const fromCwd = path.resolve(options.cwd, script);
  const fromRoot = path.resolve(options.root, script);
  if (path.isAbsolute(script) || /^\.\.?[\\/]/.test(script) || fromCwd === fromRoot) {
    return { path: fromCwd, from: fromCwd === fromRoot ? 'root' : 'cwd', shadowed: undefined };
  }
  const inRoot = { path: fromRoot, from: 'root' } as const;
  const inCwd = { path: fromCwd, from: 'cwd' } as const;
  const [first, second] = options.explicitRoot ? [inRoot, inCwd] : [inCwd, inRoot];
  if (!fileExists(first.path)) return { ...(fileExists(second.path) ? second : first), shadowed: undefined };
  return { ...first, shadowed: fileExists(second.path) && !sameContent(first.path, second.path) ? second.path : undefined };
}

export const commands = [
  defineCommand({
    name: 'mod run',
    summary: 'Ejecuta un script de codemods/: un codemod propio o una réplica.',
    usage: 'mod run --script <archivo.ts> [--target <conjunto>] [--arg <valor>]... [--include-example] [--list-skipped]',
    description:
      'Carga el script (su export default es una función Codemod) y lo llama una vez por archivo objetivo, ya abierto con ts-morph. ' +
      'Después muestra el diff o, con --write, escribe. Si el script falla en un archivo, se avisa, ese archivo no se toca y se sigue con el resto ' +
      '(el comando termina con código 1). La ruta del script es relativa al directorio actual o a la raíz: con --root se busca primero en esa raíz ' +
      '(el script va con el monorepo sobre el que se trabaja) y sin --root, primero en el directorio actual; una ruta que empieza por "./" o "../" ' +
      'es siempre desde el directorio actual. Si existe en los dos sitios con contenido distinto, se avisa de cuál se ejecuta. ' +
      'Cada --arg llega al script en "args". ' +
      'Si el script es una réplica (generada por "mod replicate"), aplica el cambio aprendido a los destinos que ella misma declara: ' +
      '--target y --arg no se usan; --filter sí acota. El archivo de ejemplo de la réplica no se toca; si aquí no tiene el cambio ' +
      '(otro monorepo con --root, otra rama), se avisa y --include-example lo trata como un destino más. ' +
      'Una réplica termina con código 0 si al menos un destino recibe el cambio o ya lo tenía, y con 1 si no aplica en ninguno.',
    options: {
      script: { type: 'string', description: 'Ruta del script de codemod.', required: true, valueName: 'archivo' },
      arg: {
        type: 'string',
        multiple: true,
        description: 'Valor que se pasa al script (en "args").',
        valueName: 'valor',
      },
      target: targetOption('handlers', CODE_TARGET_KINDS),
      'include-example': {
        type: 'boolean',
        description: 'Solo réplicas: trata también el archivo de ejemplo como destino (otro monorepo u otra rama donde no tiene el cambio).',
      },
      'list-skipped': {
        type: 'boolean',
        description: 'Solo réplicas: lista TODOS los destinos que no aplican, uno por línea (sin cortar a 8 por motivo).',
      },
    },
    examples: [
      'mod run --script codemods/add-cors-headers.ts',
      `mod run --script codemods/add-cors-headers.ts --filter "user-*" --write`,
      'mod run --script codemods/set-timeout.ts --target tests --arg 30',
      `mod run --script codemods/replica-user-create-index.ts --filter "order-*"`,
    ],
    writes: true,
    async run(ctx) {
      const script = ctx.args.requireString('script');
      const args = ctx.args.list('arg');
      const ws = ctx.workspace();

      // La ruta vale desde donde estés o desde la raíz del monorepo; con --root manda la raíz.
      const resolved = resolveScriptPath(script, { cwd: ctx.cwd, root: ws.root, explicitRoot: ctx.common.root !== undefined });
      const scriptPath = resolved.path;
      if (!fileExists(scriptPath)) {
        // El mensaje enseña la ruta tal y como la escribió el usuario, no la absoluta.
        throw new UserError(`No existe el script de codemod "${toPosix(script)}".`, {
          hint: `La ruta es relativa al directorio actual o a la raíz del monorepo. Crea uno con: ${CLI} new codemod <nombre>`,
        });
      }
      if (resolved.shadowed !== undefined) {
        // Dos scripts distintos con la misma ruta: que no quede duda de cuál se ejecuta ni de cómo pedir el otro.
        const [used, other] = resolved.from === 'root' ? ['la raíz del monorepo', 'el directorio actual'] : ['el directorio actual', 'la raíz del monorepo'];
        ctx.out.warn(
          `Aviso: "${toPosix(script)}" existe en ${used} y en ${other}, con contenido distinto. Se ejecuta el que está en ${used}: ${toPosix(scriptPath)}\n` +
            `       Para ejecutar el otro: --script ${quoteArg(toPosix(resolved.shadowed))}`,
        );
      }
      const loaded = await loadScript(scriptPath, ctx.cwd);

      // Una réplica (script de "mod replicate") trae sus propios destinos: se
      // ejecuta con el mismo motor que la generó. --target y --arg no le aplican.
      if (loaded.kind === 'replica') {
        if (args.length > 0) ctx.out.warn('Aviso: una réplica no usa --arg; se ignora.');
        if (ctx.args.given('target')) {
          ctx.out.warn('Aviso: una réplica trae sus propios destinos (su campo "targets"); --target se ignora. Para acotar, usa --filter.');
        }
        return runReplica(ctx, loaded.replica, {
          rerun: `mod run --script ${quoteArg(toPosix(script))}`,
          includeExample: ctx.args.flag('include-example'),
          listSkipped: ctx.args.flag('list-skipped'),
          extra: { script: toPosix(script) },
        });
      }
      if (ctx.args.flag('include-example')) ctx.out.warn('Aviso: --include-example solo vale para réplicas; se ignora.');
      if (ctx.args.flag('list-skipped')) ctx.out.warn('Aviso: --list-skipped solo vale para réplicas; se ignora.');
      const codemod = loaded.codemod;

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
