// EL motor de réplicas: aplica el cambio aprendido de un archivo de ejemplo a
// UN destino y dice qué pasó. Es la única lógica de aplicación: la usan por
// igual `boiled mod replicate` (al aprender y al aplicar) y `boiled mod run`
// cuando ejecuta un script guardado, así que el resultado es el mismo.
//
// Regla de oro: nunca adivina. Si un paso no encaja con seguridad, el archivo
// entero queda como "no aplica" (con el motivo) y no se toca.
import { stripBom, toLf } from '../eol.ts';
import { applyJsonOps } from './json.ts';
import { detectIndentUnit, joinLines, splitLines } from './lines.ts';
import { instantiateNames, mapReplicaFile, nameVariants } from './names.ts';
import { applyImportStep, applyScopedInsert, isCodeFile, syntaxErrorCount } from './structure.ts';
import { applyTextStep } from './text-steps.ts';
import type { FileOutcome, ReplicaFile, ReplicaStep } from './types.ts';

export interface ApplyOptions {
  /** Ruta del destino (decide si es TypeScript, TSX…). */
  relPath: string;
  /** Valor de `{name}` en el destino: con él se rellenan los marcadores. */
  name?: string | undefined;
  /** `--force`: un archivo nuevo sobrescribe al que ya existe con otro contenido. */
  force?: boolean | undefined;
}

/** Un texto se parece a un binario si trae bytes nulos o caracteres mal decodificados. */
function looksBinary(text: string): boolean {
  return text.includes('\u0000') || text.includes('\uFFFD');
}

type Internal = 'applied' | 'done' | 'absent';

function applySteps(text: string, steps: readonly ReplicaStep[], relPath: string, exampleUnit: string | undefined): FileOutcome {
  const reasons: string[] = [];
  const notes: string[] = [];
  const absent: string[] = [];
  const results: Internal[] = [];
  let { lines, finalNewline } = splitLines(text);
  const unit = exampleUnit ?? detectIndentUnit(lines);

  steps.forEach((step, index) => {
    const label = steps.length > 1 ? `paso ${index + 1}: ` : '';
    if (step.kind === 'import') {
      if (!isCodeFile(relPath)) {
        reasons.push(`${label}los pasos "import" solo valen en archivos TypeScript`);
        return;
      }
      const outcome = applyImportStep(joinLines(lines, finalNewline), relPath, step);
      if (outcome.status === 'skip') reasons.push(label + outcome.reason);
      else if (outcome.status === 'applied') {
        ({ lines, finalNewline } = splitLines(outcome.text));
        results.push('applied');
      } else results.push('done');
      return;
    }
    if (step.kind === 'insert' && step.at !== undefined) {
      const outcome = applyScopedInsert(lines, relPath, step, unit);
      if (outcome.status === 'skip') reasons.push(label + outcome.reason);
      else if (outcome.status === 'applied') {
        lines = outcome.lines;
        results.push('applied');
      } else results.push('done');
      return;
    }
    const outcome = applyTextStep(lines, step, { exampleUnit: unit });
    switch (outcome.status) {
      case 'skip':
        reasons.push(label + outcome.reason);
        break;
      case 'applied':
        lines = outcome.lines;
        results.push('applied');
        if (outcome.note !== undefined) notes.push(label + outcome.note);
        break;
      case 'done':
        results.push('done');
        break;
      case 'absent':
        // Un borrado opcional que no encuentra nada no cuenta: se sigue con lo demás.
        if (step.kind === 'delete' && step.optional === true) results.push('done');
        else {
          results.push('absent');
          absent.push(label + outcome.what);
        }
        notes.push(`${label}nada que borrar: no está ${outcome.what} (ya se borró o nunca estuvo)`);
        break;
    }
  });

  if (reasons.length > 0) return { status: 'skip', reasons, notes: [] };
  const changes = results.includes('applied');
  if (changes && absent.length > 0) {
    // Borrar esto y hacer lo demás iban juntos en el ejemplo: aplicar solo una parte sería adivinar.
    return {
      status: 'skip',
      reasons: absent.map(
        (what) => `no está el bloque que había que borrar (${what}) y el resto del cambio sí aplicaría; si da igual, pon "optional: true" en ese paso`,
      ),
      notes: [],
    };
  }
  const next = joinLines(lines, finalNewline);
  if (!changes || next === text) return { status: 'done', reasons: [], notes };

  // Red de seguridad: un resultado que deja de ser TypeScript válido no se escribe.
  if (isCodeFile(relPath) && syntaxErrorCount(next, relPath) > syntaxErrorCount(text, relPath)) {
    return { status: 'skip', reasons: ['el resultado no sería TypeScript válido: revísalo a mano'], notes: [] };
  }
  return { status: 'apply', text: next, reasons: [], notes };
}

/**
 * Aplica el cambio de `file` (una entrada de `files` de la réplica) al
 * contenido actual de un destino. `current` es el texto en disco, o
 * `undefined` si el destino no existe. No escribe nada: devuelve el texto
 * nuevo (con `\n`; quien escribe conserva el fin de línea y el BOM).
 */
export function applyReplicaFile(file: ReplicaFile, current: string | undefined, options: ApplyOptions): FileOutcome {
  const variants = options.name === undefined ? undefined : nameVariants(options.name);
  const own = variants === undefined ? file : mapReplicaFile(file, (text) => instantiateNames(text, variants));
  const text = current === undefined ? undefined : toLf(stripBom(current));

  if (text !== undefined && looksBinary(text)) {
    return { status: 'skip', reasons: ['no parece un archivo de texto UTF-8'], notes: [] };
  }

  if (own.create !== undefined) {
    const content = own.create.join('\n');
    if (text === undefined) return { status: 'apply', text: content, reasons: [], notes: [] };
    if (text === content) return { status: 'done', reasons: [], notes: [] };
    if (options.force === true) return { status: 'apply', text: content, reasons: [], notes: [] };
    return { status: 'skip', reasons: ['el archivo ya existe con otro contenido (con --force se sobrescribe)'], notes: [] };
  }

  if (text === undefined) return { status: 'skip', reasons: ['el archivo no existe'], notes: [] };
  if (own.json !== undefined) return applyJsonOps(text, own.json);
  return applySteps(text, own.steps ?? [], options.relPath, own.indent);
}
