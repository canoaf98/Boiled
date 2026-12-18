import path from 'node:path';
import {
  assertCamelName,
  defineCommand,
  dirExists,
  discoverUnits,
  findUnit,
  isInside,
  toLf,
  UsageError,
  UserError,
  type Workspace,
} from '../../core/index.ts';
import { addBarrelExport, nodeFunctionTemplate } from '../../templates/node/function.ts';

interface Destination {
  /** Directorio donde se crean los archivos, relativo a la raíz. */
  dir: string;
  /** Barril (`index.ts`) al que añadir el export, si procede. */
  barrel: string | undefined;
}

/**
 * Resuelve `--in`:
 * - un paquete (nombre, nombre de paquete o ruta) → su carpeta `src/`, con barril `src/index.ts`;
 * - una lambda → su carpeta (su `index.ts` es el handler, no un barril: no se toca);
 * - cualquier otro directorio del monorepo → ese directorio, con su `index.ts` si lo tiene.
 */
function resolveDestination(ws: Workspace, ref: string, cwd: string): Destination {
  const units = discoverUnits(ws).filter((unit) => unit.kind !== 'web');
  const fromUnit = (relDir: string, kind: string): Destination =>
    kind === 'package' ? { dir: `${relDir}/src`, barrel: `${relDir}/src/index.ts` } : { dir: relDir, barrel: undefined };

  try {
    const unit = findUnit(ws, ref, ['package', 'lambda']);
    return fromUnit(unit.relDir, unit.kind);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    // No es un paquete ni una lambda: quizá es una ruta (desde la raíz o desde donde estás).
    for (const base of [ws.root, cwd]) {
      const absolute = path.resolve(base, ref);
      if (!isInside(ws.root, absolute) || !dirExists(absolute)) continue;
      // ws.rel lanza si la carpeta es un enlace que apunta fuera de la raíz.
      const relDir = ws.rel(absolute);
      if (relDir === '') continue; // La raíz del monorepo no es un destino válido.
      const unit = units.find((candidate) => candidate.relDir === relDir);
      return unit === undefined ? { dir: relDir, barrel: `${relDir}/index.ts` } : fromUnit(unit.relDir, unit.kind);
    }
    throw error;
  }
}

export const commands = [
  defineCommand({
    name: 'new function',
    summary: 'Crea una función de Node con su prueba dentro de un paquete o lambda.',
    usage: 'new function <nombre> --in <paquete>',
    description: [
      'Genera <nombre>.ts (una función exportada y tipada) y <nombre>.test.ts en el destino:',
      'en src/ si es un paquete, en su carpeta si es una lambda, o en el directorio que indiques.',
      'Si el destino tiene un index.ts de barril, le añade el export (una sola vez).',
      'Busca los comentarios TODO para saber dónde escribir tu código.',
    ].join('\n'),
    positionals: [
      { name: 'nombre', description: 'Nombre de la función en camelCase, p. ej. formatDate.' },
    ],
    options: {
      in: {
        type: 'string',
        description: 'Destino: nombre de carpeta, nombre de paquete o ruta de un paquete, lambda o directorio.',
        required: true,
        valueName: 'paquete',
      },
    },
    examples: [
      'new function formatDate --in shared',
      'new function parseOrder --in user-create --write',
      'new function slugify --in packages/shared/src/text --write',
    ],
    writes: true,
    run(ctx) {
      const name = ctx.args.positional(0);
      assertCamelName(name, 'función');
      if (name === 'index') {
        throw new UsageError('Una función no se puede llamar "index": ese archivo es el barril o el handler.');
      }

      const ws = ctx.workspace();
      const { dir, barrel } = resolveDestination(ws, ctx.args.requireString('in'), ctx.cwd);

      const plan = ctx.plan();
      for (const file of nodeFunctionTemplate(dir, name)) {
        plan.create(file.path, file.content);
      }
      if (barrel !== undefined && plan.exists(barrel)) {
        // toLf: la transformación trabaja con LF y el plan devuelve el fin de línea original.
        plan.update(barrel, (text) => addBarrelExport(toLf(text), name));
      }
      return ctx.finish(plan);
    },
  }),
];
