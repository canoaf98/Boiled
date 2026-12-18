import path from 'node:path';
import {
  assertUnitName,
  CLI,
  defineCommand,
  isRecord,
  readJsonIfExists,
  readRootVersions,
  readTextIfExists,
  toPosix,
  UsageError,
  UserError,
  type Workspace,
} from '../../core/index.ts';
import { HTTP_METHODS, type HttpMethod, isHttpMethod, nodeLambdaTemplate } from '../../templates/node/lambda.ts';

/** Lee `--method` sin distinguir mayúsculas de minúsculas. */
function parseMethod(value: string | undefined): HttpMethod {
  const method = (value ?? 'GET').trim().toUpperCase();
  if (!isHttpMethod(method)) {
    throw new UsageError(`--method "${value}" no es válido.`, `Valores posibles: ${HTTP_METHODS.join(', ')}.`);
  }
  return method;
}

/** Valida `--dir`: una ruta relativa dentro del monorepo. Devuelve la ruta con `/`. */
function parseDir(value: string | undefined, ws: Workspace): string {
  if (value === undefined) return ws.config.lambdasDir;
  const segments = toPosix(value.trim())
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');
  if (path.isAbsolute(value.trim()) || segments.includes('..') || segments.length === 0) {
    throw new UsageError(
      `--dir "${value}" debe ser una ruta relativa dentro del monorepo.`,
      `Por ejemplo: --dir ${ws.config.lambdasDir}`,
    );
  }
  return segments.join('/');
}

/** Lee los nombres de `--from-file`: uno por línea; se ignoran las líneas vacías y las que empiezan por "#". */
function namesFromFile(file: string, cwd: string): string[] {
  const text = readTextIfExists(path.resolve(cwd, file));
  if (text === undefined) {
    throw new UserError(`No existe el archivo de --from-file: "${toPosix(file)}".`, {
      hint: 'La ruta es relativa al directorio desde el que lanzas el comando.',
    });
  }
  const names: string[] = [];
  text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) return;
      try {
        assertUnitName(line, 'lambda');
      } catch (error) {
        // Se añade dónde está el nombre malo: en una lista larga ahorra tiempo.
        if (error instanceof UsageError) {
          throw new UsageError(`${toPosix(file)}:${index + 1}: ${error.message}`, error.hint);
        }
        throw error;
      }
      names.push(line);
    });
  return names;
}

/** ¿Cubren los workspaces del package.json raíz al directorio `dir`? */
function isWorkspaceDir(ws: Workspace, dir: string): boolean {
  const pkg = readJsonIfExists(ws.abs('package.json'));
  const raw = isRecord(pkg) ? pkg['workspaces'] : undefined;
  const globs = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw['packages']) ? raw['packages'] : [];
  return globs.some((glob) => typeof glob === 'string' && toPosix(glob).replace(/^\.\//, '') === `${dir}/*`);
}

export const commands = [
  defineCommand({
    name: 'new lambda',
    summary: 'Crea una o varias lambdas con su handler y sus pruebas.',
    usage: 'new lambda <nombre...> [--method <método>] [--dir <dir>] [--from-file <archivo>]',
    description: [
      'Genera <lambdasDir>/<nombre>/ con index.ts (exporta "handler"), index.test.ts, package.json y tsconfig.json.',
      'El handler es un boceto: busca los comentarios TODO para saber dónde escribir tu código.',
      'Las pruebas generadas pasan tal cual (caso feliz y casos de error).',
      'Puedes crear varias a la vez: escribe varios nombres o pásalos en un archivo, uno por línea.',
    ].join('\n'),
    positionals: [
      {
        name: 'nombre',
        description: 'Nombre de la lambda en kebab-case, p. ej. user-create.',
        required: false,
        variadic: true,
      },
    ],
    options: {
      method: {
        type: 'string',
        valueName: 'método',
        description: `Método HTTP que atiende: ${HTTP_METHODS.join(', ')}. POST, PUT y PATCH leen el cuerpo JSON.`,
        default: 'GET',
      },
      dir: {
        type: 'string',
        valueName: 'dir',
        description: 'Directorio donde se crean, relativo a la raíz. Por defecto, lambdasDir de boiled.config.json.',
      },
      'from-file': {
        type: 'string',
        valueName: 'archivo',
        description: 'Archivo con un nombre por línea (las líneas vacías y las que empiezan por "#" se ignoran).',
      },
    },
    examples: [
      'new lambda user-create',
      'new lambda user-create --method POST --write',
      'new lambda user-list user-get user-delete --write',
      'new lambda --from-file lista.txt --write',
    ],
    writes: true,
    run(ctx) {
      // 1. Validar todo ANTES de tocar nada.
      const method = parseMethod(ctx.args.string('method'));
      const typed = ctx.args.rest(0);
      for (const name of typed) assertUnitName(name, 'lambda');

      const file = ctx.args.string('from-file');
      const fromFile = file === undefined ? [] : namesFromFile(file, ctx.cwd);
      // Un nombre repetido se crea una sola vez.
      const names = [...new Set([...typed, ...fromFile])];
      if (names.length === 0) {
        throw new UsageError(
          file === undefined ? 'Falta el argumento <nombre>.' : `El archivo "${toPosix(file)}" no contiene ningún nombre.`,
          `Escribe al menos un nombre: ${CLI} new lambda user-create`,
        );
      }

      const ws = ctx.workspace();
      const dir = parseDir(ctx.args.string('dir'), ws);
      if (!isWorkspaceDir(ws, dir)) {
        ctx.out.warn(
          `Aviso: "${dir}/*" no está en los workspaces del package.json raíz. ` +
            'Añádelo (y a vitest.config.ts) para que yarn y las pruebas vean estas lambdas.',
        );
      }

      // 2. Planificar: nunca sobrescribe sin --force.
      const versions = readRootVersions(ws.root);
      const plan = ctx.plan();
      for (const name of names) {
        for (const item of nodeLambdaTemplate(ws.config, name, { method, dir, versions })) {
          plan.create(item.path, item.content);
        }
      }

      // 3. Dry-run o escritura, según --write.
      return ctx.finish(plan);
    },
  }),
];
