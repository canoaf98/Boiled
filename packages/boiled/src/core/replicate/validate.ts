// Comprueba la forma de una réplica cargada de un script. El script lo puede
// haber retocado una persona: los errores dicen qué falta y dónde.
import { UserError } from '../errors.ts';
import { isRecord } from '../fs.ts';
import { unsafeTargetsReason } from './pattern.ts';
import type { Replica } from './types.ts';

const POSITIONS = ['start', 'end', 'before-return', 'after-imports'];
const JSON_OPS = ['set', 'delete', 'add-item', 'remove-item'];

/** ¿Es el export por defecto de un script una réplica (y no una función Codemod)? */
export function isReplicaLike(value: unknown): boolean {
  return isRecord(value) && value['kind'] === 'replica';
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Valida y devuelve la réplica. `label` es la ruta del script para los
 * mensajes. Lanza `UserError` con el primer problema que encuentra.
 */
export function parseReplica(value: unknown, label: string): Replica {
  const fail = (where: string, problem: string): never => {
    throw new UserError(`La réplica "${label}" no es válida: ${where} ${problem}.`, {
      hint: 'Compárala con una recién generada (yarn boiled mod replicate --from <archivo> --only-script) o mira docs/CODEMODS.md.',
    });
  };
  if (!isRecord(value) || value['kind'] !== 'replica') return fail('el export por defecto', `debe ser un objeto con kind: 'replica'`);
  if (value['together'] !== undefined && typeof value['together'] !== 'boolean') fail('"together"', 'debe ser true o false');
  const files = value['files'];
  if (!Array.isArray(files) || files.length === 0) return fail('"files"', 'debe ser una lista con al menos un archivo');

  files.forEach((file: unknown, fileIndex) => {
    const at = `files[${fileIndex}]`;
    if (!isRecord(file)) return fail(at, 'debe ser un objeto');
    if (typeof file['example'] !== 'string' || file['example'] === '') fail(at, 'necesita "example" (el archivo que se editó a mano)');
    const targets = file['targets'];
    if (typeof targets !== 'string' || targets.trim() === '') return fail(at, 'necesita "targets" (el patrón de destinos)');
    const unsafe = unsafeTargetsReason(targets);
    if (unsafe !== undefined) fail(`${at}.targets`, `("${targets}") ${unsafe}`);
    if (file['indent'] !== undefined && (typeof file['indent'] !== 'string' || !/^[ \t]+$/.test(file['indent']))) {
      fail(`${at}.indent`, 'debe ser espacios o un tabulador');
    }
    const kinds = ['steps', 'json', 'create'].filter((key) => file[key] !== undefined);
    if (kinds.length !== 1) return fail(at, 'debe tener exactamente uno de "steps", "json" o "create"');

    if (file['create'] !== undefined && !isStringList(file['create'])) fail(`${at}.create`, 'debe ser una lista de líneas (textos)');

    if (file['json'] !== undefined) {
      const ops = file['json'];
      if (!Array.isArray(ops) || ops.length === 0) return fail(`${at}.json`, 'debe ser una lista con al menos una operación');
      ops.forEach((op: unknown, opIndex) => {
        const where = `${at}.json[${opIndex}]`;
        if (!isRecord(op)) return fail(where, 'debe ser un objeto');
        if (typeof op['op'] !== 'string' || !JSON_OPS.includes(op['op'])) fail(where, `necesita "op": ${JSON_OPS.join(', ')}`);
        if (!isStringList(op['path']) || op['path'].length === 0) fail(where, 'necesita "path": la lista de claves hasta el campo');
        if (op['op'] === 'set' && !('value' in op)) fail(where, 'necesita "value"');
        if ((op['op'] === 'add-item' || op['op'] === 'remove-item') && !('item' in op)) fail(where, 'necesita "item"');
        if (op['afterKey'] !== undefined && typeof op['afterKey'] !== 'string') fail(`${where}.afterKey`, 'debe ser un texto');
      });
    }

    if (file['steps'] !== undefined) {
      const steps = file['steps'];
      if (!Array.isArray(steps) || steps.length === 0) return fail(`${at}.steps`, 'debe ser una lista con al menos un paso');
      steps.forEach((step: unknown, stepIndex) => {
        const where = `el paso ${stepIndex + 1} de ${at}`;
        if (!isRecord(step)) return fail(where, 'debe ser un objeto');
        for (const key of ['before', 'after', 'find', 'put', 'needs', 'named']) {
          if (step[key] !== undefined && !isStringList(step[key])) fail(where, `tiene "${key}" mal: debe ser una lista de textos`);
        }
        switch (step['kind']) {
          case 'import':
            if (typeof step['module'] !== 'string' || step['module'] === '') fail(where, 'necesita "module"');
            if (step['default'] !== undefined && typeof step['default'] !== 'string') fail(where, 'tiene "default" mal: debe ser un texto');
            break;
          case 'insert': {
            if (!isStringList(step['put']) || step['put'].length === 0) fail(where, 'necesita "put": las líneas que se insertan');
            const positions = step['at'] === undefined ? [] : Array.isArray(step['at']) ? step['at'] : [step['at']];
            if (positions.some((position) => typeof position !== 'string' || !POSITIONS.includes(position))) {
              fail(where, `tiene "at" mal: valores posibles ${POSITIONS.join(', ')}`);
            }
            if (step['in'] !== undefined && typeof step['in'] !== 'string') fail(where, 'tiene "in" mal: debe ser un texto');
            if (step['in'] !== undefined && positions.length === 0) fail(where, 'tiene "in" pero le falta "at"');
            const anchored = step['before'] !== undefined || step['after'] !== undefined || step['atStart'] === true || step['atEnd'] === true;
            if (positions.length === 0 && !anchored) fail(where, 'no dice dónde insertar: necesita "at", o las anclas "before" / "after"');
            break;
          }
          case 'replace':
            if (!isStringList(step['find']) || step['find'].length === 0) fail(where, 'necesita "find": las líneas que se buscan');
            if (!isStringList(step['put'])) fail(where, 'necesita "put": las líneas que se ponen en su lugar');
            break;
          case 'delete':
            if (!isStringList(step['find']) || step['find'].length === 0) fail(where, 'necesita "find": las líneas que se borran');
            break;
          default:
            fail(where, 'necesita "kind": import, insert, replace o delete');
        }
      });
    }
  });
  return value as unknown as Replica;
}
