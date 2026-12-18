// Convierte una réplica en el texto de su script (`codemods/<nombre>.ts`):
// un objeto de datos comentado en español, pensado para leerlo y retocarlo.
import { createHash } from 'node:crypto';
import { toLf } from '../eol.ts';
import { CLI } from '../help.ts';
import { NAME_MARKERS, nameVariants } from './names.ts';
import { NAME_SLOT } from './pattern.ts';
import type { ImportStep, JsonOp, Replica, ReplicaFile, ReplicaPosition, ReplicaStep } from './types.ts';

export interface RenderOptions {
  /** Nombre del script (sin extensión). */
  name: string;
  /** Ruta del script relativa a la raíz, para las instrucciones de uso. */
  scriptPath: string;
  /** Comando con el que se generó (sin el prefijo `yarn boiled`). */
  command: string;
  /** Con qué se comparó cada ejemplo: `HEAD`, `main`, `el commit abc123`. */
  against: string;
  /** Nombre propio del ejemplo, si se generalizó. */
  exampleName?: string | undefined;
  /** Identificador del cambio hecho a mano (`changeFingerprint`). */
  change?: string | undefined;
}

/** Literal de cadena de TypeScript: comillas simples, o dobles si el texto lleva comillas simples. */
export function quote(text: string): string {
  const mark = text.includes("'") && !text.includes('"') ? '"' : "'";
  const body = text
    .replaceAll('\\', '\\\\')
    .replaceAll(mark, `\\${mark}`)
    .replaceAll('\t', '\\t')
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    // Otros caracteres de control (y los separadores de línea Unicode) se escapan.
    .replace(/[\u0000-\u001f\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `${mark}${body}${mark}`;
}

/**
 * Deja un texto en UNA línea para meterlo en un comentario `//`: los saltos de línea (también los
 * separadores Unicode, que para JavaScript terminan la línea) y demás caracteres de control se
 * escriben escapados. Sin esto, un valor con un salto de línea se saldría del comentario y el resto
 * quedaría como código que `mod run` ejecuta al cargar el script.
 */
export function commentLine(text: string): string {
  return text
    .replaceAll('\r', '\\r')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t')
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

const isIdentifier =(key: string): boolean => /^[A-Za-z_$][\w$]*$/.test(key);

/** Un valor JSON como literal de TypeScript, en una línea si es corto. */
export function literal(value: unknown, pad = ''): string {
  if (typeof value === 'string') return quote(value);
  if (value === null || typeof value !== 'object') return String(value);
  const inner = `${pad}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    const items = value.map((item) => literal(item, inner));
    const oneLine = `[${items.join(', ')}]`;
    return oneLine.length <= 80 && !oneLine.includes('\n') ? oneLine : `[\n${items.map((item) => `${inner}${item},`).join('\n')}\n${pad}]`;
  }
  const entries = Object.entries(value).map(([key, item]) => `${isIdentifier(key) ? key : quote(key)}: ${literal(item, inner)}`);
  if (entries.length === 0) return '{}';
  const oneLine = `{ ${entries.join(', ')} }`;
  return oneLine.length <= 80 && !oneLine.includes('\n') ? oneLine : `{\n${entries.map((entry) => `${inner}${entry},`).join('\n')}\n${pad}}`;
}

function linesField(out: string[], pad: string, comment: string, key: string, lines: readonly string[] | undefined): void {
  if (lines === undefined || lines.length === 0) return;
  out.push(`${pad}// ${comment}`, `${pad}${key}: [`);
  for (const line of lines) out.push(`${pad}  ${quote(line)},`);
  out.push(`${pad}],`);
}

const POSITION: Readonly<Record<ReplicaPosition, string>> = {
  start: 'al principio',
  end: 'al final',
  'before-return': 'antes del return final',
  'after-imports': 'tras los imports',
};

function importSummary(step: ImportStep): string {
  const names = [...(step.default === undefined ? [] : [step.default]), ...(step.named ?? [])].map((name) => `«${name}»`);
  return names.length === 0 ? `el import "${step.module}"` : `${names.join(', ')} de "${step.module}"`;
}

function renderStep(step: ReplicaStep, number: number, pad: string): string[] {
  const out: string[] = [];
  const inner = `${pad}  `;
  const title = (text: string): void => {
    out.push(`${pad}// Paso ${number}: ${text}`, `${pad}{`, `${inner}kind: ${quote(step.kind)},`);
  };

  if (step.kind === 'import') {
    title(
      step.remove === true
        ? `quitar el import de ${importSummary(step)} (solo si ya no se usa).`
        : `importar ${importSummary(step)} (con el árbol de TypeScript: no lo duplica si ya está).`,
    );
    out.push(`${inner}module: ${quote(step.module)},`);
    if (step.default !== undefined) out.push(`${inner}default: ${quote(step.default)},`);
    if (step.named !== undefined) out.push(`${inner}named: ${literal(step.named)},`);
    if (step.typeOnly === true) out.push(`${inner}typeOnly: true,`);
    if (step.remove === true) out.push(`${inner}remove: true,`);
  } else if (step.kind === 'insert' && step.at !== undefined) {
    const positions = Array.isArray(step.at) ? step.at : [step.at];
    const where = step.in === undefined ? 'del archivo' : `de «${step.in}»`;
    title(`insertar líneas ${positions.map((at) => POSITION[at]).join(' = ')} ${where} (por estructura: da igual el texto de alrededor).`);
    if (step.in !== undefined) {
      out.push(`${inner}// Dónde: la función, interfaz o describe con este nombre.`, `${inner}in: ${quote(step.in)},`);
    }
    if (positions.length > 1) {
      out.push(
        `${inner}// En el ejemplo estas posiciones eran el mismo sitio. En un destino donde no lo sean`,
        `${inner}// no se toca nada: deja aquí solo la que quieres.`,
      );
    }
    out.push(`${inner}at: ${literal(step.at)},`);
    linesField(out, inner, 'Se inserta:', 'put', step.put);
    if (step.needs !== undefined && step.needs.length > 0) {
      out.push(
        `${inner}// Nombres que usan las líneas nuevas: si alguno no existe en ese punto de un destino, no aplica.`,
        `${inner}needs: ${literal(step.needs)},`,
      );
    }
  } else {
    title(
      step.kind === 'insert' ? 'insertar líneas entre sus anclas.' : step.kind === 'replace' ? 'cambiar un bloque.' : 'borrar un bloque.',
    );
    linesField(out, inner, 'Ancla: líneas de justo encima (no cambian).', 'before', step.before);
    if (step.kind !== 'insert') linesField(out, inner, step.kind === 'delete' ? 'Se borra:' : 'Se busca:', 'find', step.find);
    if (step.kind !== 'delete') linesField(out, inner, step.kind === 'insert' ? 'Se inserta:' : 'Se pone en su lugar:', 'put', step.put);
    linesField(out, inner, 'Ancla: líneas de justo debajo (no cambian).', 'after', step.after);
    if (step.atStart === true) out.push(`${inner}// El ancla de arriba llega al principio del archivo.`, `${inner}atStart: true,`);
    if (step.atEnd === true) out.push(`${inner}// El ancla de abajo llega al final del archivo.`, `${inner}atEnd: true,`);
    if (step.kind === 'delete' && step.optional === true) {
      out.push(`${inner}// Si el bloque no está, se sigue con los demás pasos.`, `${inner}optional: true,`);
    }
  }
  out.push(`${pad}},`);
  return out;
}

function renderJsonOp(op: JsonOp, pad: string): string[] {
  const label = `"${op.path.join('.')}"`;
  const inner = `${pad}  `;
  const fields: string[] = [`op: ${quote(op.op)}`, `path: ${literal(op.path)}`];
  let comment: string;
  switch (op.op) {
    case 'set':
      fields.push(`value: ${literal(op.value, inner)}`);
      if ('was' in op) {
        fields.push(`was: ${literal(op.was, inner)}`);
        comment = `Cambia ${label}, solo donde vale lo mismo que en el ejemplo ("was"; quítalo para imponer el valor).`;
      } else if (op.isNew === true) {
        fields.push('isNew: true');
        comment = `Añade ${label}. Si un destino ya la tiene con otro valor, no se toca (quita "isNew" para imponerla).`;
      } else {
        comment = `Fija ${label}, valga lo que valga.`;
      }
      if (op.afterKey !== undefined) fields.push(`afterKey: ${quote(op.afterKey)}`);
      break;
    case 'delete':
      if ('was' in op) fields.push(`was: ${literal(op.was, inner)}`);
      comment = `Borra ${label}${'was' in op ? ', solo si vale lo mismo que en el ejemplo ("was")' : ''}.`;
      break;
    case 'add-item':
      fields.push(`item: ${literal(op.item, inner)}`);
      comment = `Añade un elemento a la lista ${label} (si no está ya).`;
      break;
    case 'remove-item':
      fields.push(`item: ${literal(op.item, inner)}`);
      comment = `Quita un elemento de la lista ${label}.`;
      break;
  }
  const oneLine = `${pad}{ ${fields.join(', ')} },`;
  const body = oneLine.length <= 110 && !oneLine.includes('\n') ? [oneLine] : [`${pad}{`, ...fields.map((field) => `${inner}${field},`), `${pad}},`];
  return [`${pad}// ${comment}`, ...body];
}

function renderFile(file: ReplicaFile, pad: string): string[] {
  const inner = `${pad}  `;
  const out: string[] = [`${pad}{`];
  out.push(`${inner}// Archivo que editaste a mano (nunca es destino).`, `${inner}example: ${quote(file.example)},`);
  out.push(
    file.targets.includes(NAME_SLOT)
      ? `${inner}// Dónde se repite. ${NAME_SLOT} es el segmento que da nombre a cada destino; "*" es cualquier otro.`
      : `${inner}// Dónde se repite ("*" es cualquier segmento).`,
    `${inner}targets: ${quote(file.targets)},`,
  );
  if (file.create !== undefined) {
    linesField(out, inner, 'Archivo nuevo: se crea con estas líneas en cada directorio que casa con "targets".', 'create', file.create);
  } else if (file.json !== undefined) {
    out.push(`${inner}// Archivo JSON: se cambia clave a clave (no se pega texto).`, `${inner}json: [`);
    for (const op of file.json) out.push(...renderJsonOp(op, `${inner}  `));
    out.push(`${inner}],`);
  } else {
    if (file.indent !== undefined) {
      out.push(
        `${inner}// Sangría del ejemplo: sirve para recolocar las líneas nuevas en archivos con otra sangría.`,
        `${inner}indent: ${quote(file.indent)},`,
      );
    }
    out.push(`${inner}steps: [`);
    (file.steps ?? []).forEach((step, index) => out.push(...renderStep(step, index + 1, `${inner}  `)));
    out.push(`${inner}],`);
  }
  out.push(`${pad}},`);
  return out;
}

/** Texto completo del script de una réplica. */
export function renderReplicaScript(replica: Replica, options: RenderOptions): string {
  const examples = replica.files.map((file) => file.example);
  const run = `${CLI} mod run --script ${options.scriptPath}`;
  const header: string[] = [
    `Réplica "${options.name}": cambio aprendido de ${examples.join(', ')} (comparado con ${options.against}).`,
    `Generado con: ${CLI} ${options.command}`,
    ...(options.change === undefined
      ? []
      : [`Cambio: ${options.change} (identifica la edición a mano de la que se aprendió; no lo toques)`]),
    'Huella: pendiente',
    '',
    `Probar:  ${run}`,
    `Aplicar: ${run} --write`,
    '(desde la raíz del monorepo; desde otra carpeta, añade --root <ruta-del-monorepo>. Para acotar: --filter "<glob>")',
    '',
    'Cómo se lee:',
    ` - "targets" dice en qué archivos se repite el cambio. El archivo de ejemplo nunca se toca.`,
    ' - Los pasos se aplican en orden. Las líneas se comparan sin mirar la sangría ni los espacios.',
    ' - "before" y "after" son las líneas vecinas: sirven de ancla y no cambian.',
    ' - En "find", "before" y "after" puedes escribir {{1}}, {{2}}… = "aquí puede ir cualquier cosa";',
    '   en "put", {{1}} repite lo que casó.',
  ];
  const sample = nameVariants('order-list');
  if (options.exampleName !== undefined && sample !== undefined) {
    header.push(
      ` - El nombre del ejemplo ("${options.exampleName}") se cambió por marcadores; en cada destino valen su propio nombre:`,
      `     ${NAME_MARKERS.kebab} → ${sample.kebab}   ${NAME_MARKERS.camel} → ${sample.camel}   ${NAME_MARKERS.pascal} → ${sample.pascal}`,
      `     ${NAME_MARKERS.snake} → ${sample.snake}   ${NAME_MARKERS.constant} → ${sample.constant}`,
    );
  } else {
    header.push(' - Los nombres NO se generalizan: el texto se copia tal cual a todos los destinos.');
  }
  header.push(
    ' - Si un destino no encaja con seguridad (falta un ancla, o aparece dos veces), NO se toca',
    '   y sale en la lista "no aplica" con el motivo. Cómo retocar este archivo: docs/CODEMODS.md',
  );

  const out: string[] = [
    `import type { Replica } from '@boiled/cli';`,
    '',
    // Comentarios de línea y no /** */: un patrón como "lambdas/*/index.ts" cerraría el bloque.
    ...header.map((line) => (line === '' ? '//' : `// ${commentLine(line)}`)),
    'const replica: Replica = {',
    `  kind: 'replica',`,
  ];
  if (replica.together !== undefined) {
    out.push(
      '  // true = los archivos de un mismo destino van juntos: si uno no aplica, los demás tampoco se tocan.',
      `  together: ${String(replica.together)},`,
    );
  }
  out.push('  files: [');
  for (const file of replica.files) out.push(...renderFile(file, '    '));
  out.push('  ],', '};', '', 'export default replica;', '');
  return stamp(out.join('\n'));
}

const STAMP = /^\/\/ Huella: ([0-9a-f]{12}) .*\n/m;
const STAMP_SLOT = '// Huella: pendiente\n';

function fingerprint(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/** Sella el script con la huella de su contenido, para saber después si alguien lo ha retocado. */
function stamp(text: string): string {
  const body = text.replace(STAMP_SLOT, '');
  return text.replace(STAMP_SLOT, `// Huella: ${fingerprint(body)} (delata si alguien edita este archivo: "mod replicate" no pisa un script retocado, ni uno de otro cambio, sin --replace-script)\n`);
}

const CHANGE = /^\/\/ Cambio: ([0-9a-f]{12}) .*$/m;

/**
 * Identifica el cambio hecho a mano del que se aprende: la ruta de cada
 * ejemplo con su antes y su después. Dos ejecuciones sobre la misma edición
 * (con otro --at, --to, --no-names…) dan el mismo valor; otra edición, otro.
 */
export function changeFingerprint(changes: readonly { example: string; before: string | undefined; after: string }[]): string {
  const hash = createHash('sha256');
  for (const change of changes) {
    hash.update(JSON.stringify([change.example, change.before === undefined ? null : toLf(change.before), toLf(change.after)]));
  }
  return hash.digest('hex').slice(0, 12);
}

/** El identificador de cambio que lleva un script en su cabecera, si lo lleva. */
export function changeOfScript(text: string): string | undefined {
  return CHANGE.exec(text)?.[1];
}

/** ¿Está el script tal y como se generó? `false` si alguien lo editó (o no lleva huella). */
export function isUntouchedScript(text: string): boolean {
  const match = STAMP.exec(text);
  return match !== null && fingerprint(text.replace(STAMP, '')) === match[1];
}
