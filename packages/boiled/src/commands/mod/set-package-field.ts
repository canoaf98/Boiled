// Edita en masa un campo de los package.json de lambdas, webs y paquetes.
import {
  defineCommand,
  isRecord,
  parseJson,
  resolveTargets,
  toLf,
  UsageError,
  UserError,
} from '../../core/index.ts';

const ONLY = ['lambdas', 'webs', 'packages'] as const;
type Only = (typeof ONLY)[number];

/** Claves que nunca se aceptan en la ruta: tocarían el prototipo del objeto. */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Parte `scripts.build` en `['scripts', 'build']`. Un punto que forma parte
 * de la clave se escapa con `\`: `exports.\./feature` → `['exports', './feature']`.
 */
export function parseFieldPath(text: string): string[] {
  const segments: string[] = [];
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '\\' && text[index + 1] === '.') {
      current += '.';
      index += 1;
    } else if (char === '.') {
      segments.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  segments.push(current);
  if (segments.some((segment) => segment.trim() === '')) {
    throw new UsageError(`--path "${text}" no es válido: hay un tramo vacío.`, 'Ejemplo: --path scripts.build');
  }
  const forbidden = segments.find((segment) => FORBIDDEN_KEYS.has(segment));
  if (forbidden !== undefined) throw new UsageError(`--path no puede contener la clave "${forbidden}".`);
  return segments;
}

/** JSON si es válido (`true`, `3`, `{"a":1}`, `"22"`); si no, el texto tal cual. */
export function parseFieldValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * ¿Parece un objeto o una lista JSON que llegó rota? Pasa cuando la terminal
 * se come las comillas: PowerShell 5.1 convierte '{"node":">=22"}' en {node:>=22}.
 */
export function looksLikeBrokenJson(text: string): boolean {
  const trimmed = text.trim();
  if (!/^[{[]/.test(trimmed)) return false;
  try {
    JSON.parse(trimmed);
    return false;
  } catch {
    return true;
  }
}

/** Sangría del archivo: la de su primera línea sangrada. Por defecto, 2 espacios. */
export function detectIndent(text: string): string {
  return /^([ \t]+)\S/m.exec(text)?.[1] ?? '  ';
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type FieldEdit = { kind: 'set'; value: unknown } | { kind: 'delete' };

/**
 * Aplica la edición sobre `pkg` (lo modifica). Devuelve `false` si ya estaba
 * así. Lanza `Error` si un tramo intermedio de la ruta no es un objeto.
 * Las claves existentes conservan su sitio; las nuevas van al final.
 */
export function editField(pkg: Record<string, unknown>, segments: readonly string[], edit: FieldEdit): boolean {
  let node = pkg;
  for (const [index, key] of segments.slice(0, -1).entries()) {
    const next = Object.hasOwn(node, key) ? node[key] : undefined;
    if (next === undefined) {
      if (edit.kind === 'delete') return false; // No hay nada que borrar.
      const created: Record<string, unknown> = {};
      node[key] = created;
      node = created;
    } else if (isRecord(next)) {
      node = next;
    } else {
      throw new Error(`"${segments.slice(0, index + 1).join('.')}" no es un objeto`);
    }
  }
  const last = segments.at(-1);
  if (last === undefined) return false;
  const exists = Object.hasOwn(node, last);
  if (edit.kind === 'delete') {
    if (!exists) return false;
    delete node[last];
    return true;
  }
  if (exists && sameJson(node[last], edit.value)) return false;
  node[last] = edit.value;
  return true;
}

/**
 * Edita el texto de un package.json. Devuelve el texto nuevo, o `undefined`
 * si no hay nada que cambiar (así el archivo no se reformatea sin motivo).
 */
export function editPackageJson(
  text: string,
  label: string,
  segments: readonly string[],
  edit: FieldEdit,
): string | undefined {
  const lf = toLf(text);
  const pkg = parseJson(lf, label);
  if (!isRecord(pkg)) throw new Error('no contiene un objeto JSON');
  if (!editField(pkg, segments, edit)) return undefined;
  // Se conserva la sangría y si el archivo terminaba (o no) en salto de línea.
  return JSON.stringify(pkg, null, detectIndent(lf)) + (lf.endsWith('\n') ? '\n' : '');
}

export const commands = [
  defineCommand({
    name: 'mod set-package-field',
    summary: 'Fija un campo en el package.json de cada lambda, web y paquete.',
    usage: 'mod set-package-field --path <ruta.del.campo> (--value <valor> | --delete) [--only lambdas|webs|packages]',
    description:
      `La ruta usa puntos: scripts.build (un punto dentro de la clave se escapa: exports.\\./x). El valor se interpreta como JSON si es válido ` +
      `(true, 3, {"a":1}) y si no como texto; para forzar un texto como "22", escribe --value '"22"'. Con --delete se borra el campo. ` +
      `Conserva la sangría, el orden de las claves y el salto de línea final; las claves nuevas van al final de su objeto. ` +
      `No toca el package.json de la raíz.`,
    options: {
      path: { type: 'string', description: 'Ruta del campo separada por puntos.', required: true, valueName: 'ruta' },
      value: { type: 'string', description: 'Valor nuevo (obligatorio salvo con --delete).', valueName: 'valor' },
      delete: { type: 'boolean', description: 'Borra el campo en vez de fijarlo.' },
      only: {
        type: 'string',
        description: 'Limita el cambio a un tipo de unidad.',
        valueName: 'tipo',
        choices: ONLY,
      },
    },
    examples: [
      `mod set-package-field --path scripts.build --value "tsc"`,
      `mod set-package-field --path engines.node --value ">=22" --filter "lambdas/*" --write`,
      `mod set-package-field --path private --value true --only lambdas --write`,
      `mod set-package-field --path scripts.lint --delete --write`,
    ],
    writes: true,
    run(ctx) {
      const segments = parseFieldPath(ctx.args.requireString('path'));
      const rawValue = ctx.args.string('value');
      const remove = ctx.args.flag('delete');
      if (remove && rawValue !== undefined) {
        throw new UsageError('--value y --delete no se pueden usar a la vez.');
      }
      if (!remove && rawValue === undefined) {
        throw new UsageError('Falta la opción obligatoria --value.', 'Para borrar el campo usa --delete.');
      }
      if (rawValue !== undefined && looksLikeBrokenJson(rawValue)) {
        ctx.out.warn(
          `Aviso: --value empieza como JSON pero no es JSON válido; se guardará como el texto ${JSON.stringify(rawValue)}. ` +
            `Puede que la terminal se haya comido las comillas: en PowerShell escribe '{\\"a\\":1}'.`,
        );
      }
      const edit: FieldEdit = rawValue === undefined ? { kind: 'delete' } : { kind: 'set', value: parseFieldValue(rawValue) };

      const ws = ctx.workspace();
      const only = ctx.args.string('only') as Only | undefined;
      const onlyDir =
        only === undefined
          ? undefined
          : { lambdas: ws.config.lambdasDir, webs: ws.config.websDir, packages: ws.config.packagesDir }[only];
      const files = resolveTargets(ws, 'package-json', { filter: ctx.common.filter }).filter(
        (file) => onlyDir === undefined || file.startsWith(`${onlyDir}/`),
      );
      if (files.length === 0) {
        throw new UserError('No hay ningún package.json que coincida.', { hint: 'Revisa --only y --filter.' });
      }

      const plan = ctx.plan();
      const problems: string[] = [];
      for (const file of files) {
        const text = plan.read(file);
        if (text === undefined) continue;
        try {
          const next = editPackageJson(text, file, segments, edit);
          if (next !== undefined) plan.modify(file, next);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          problems.push(`  - ${file}: ${reason}`);
        }
      }
      // Ante la duda no se escribe nada: mejor arreglar esos archivos y repetir.
      if (problems.length > 0) {
        throw new UserError(`No se puede editar el campo en:\n${problems.join('\n')}`, {
          hint: 'Corrige esos archivos o exclúyelos con --filter "!<glob>". No se escribió nada.',
        });
      }
      return ctx.finish(plan);
    },
  }),
];
