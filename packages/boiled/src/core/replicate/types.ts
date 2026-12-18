// Tipos de una RÉPLICA: el cambio que `boiled mod replicate` aprende de un
// ejemplo hecho a mano y guarda en `codemods/<nombre>.ts`. El script solo
// declara estos datos; quien los aplica es siempre el mismo motor
// (`applyReplicaFile`), tanto desde `mod replicate` como desde `mod run`.

/** Posición "por estructura" de una inserción: no depende del texto de alrededor. */
export type ReplicaPosition = 'start' | 'end' | 'before-return' | 'after-imports';

/**
 * Añade (o quita, con `remove: true`) un import. Se hace con el árbol de
 * TypeScript: no lo duplica si ya está y da igual cómo esté escrito el resto.
 */
export interface ImportStep {
  kind: 'import';
  /** Módulo tal cual aparece en el import: `node:crypto`, `@boiled/shared`. */
  module: string;
  /** Nombres entre llaves: `'a'`, `'a as b'` o `'type A'`. */
  named?: string[];
  /** Nombre del import por defecto. */
  default?: string;
  /** `import type …` */
  typeOnly?: boolean;
  /** Quita en vez de añadir (solo si el nombre deja de usarse). */
  remove?: boolean;
}

/**
 * Inserta líneas nuevas. Dos formas de decir DÓNDE:
 * - por estructura: `in` (función, interfaz o `describe`) + `at`;
 * - por anclas de texto: `before` (líneas de justo encima) y `after` (de justo debajo).
 */
export interface InsertStep {
  kind: 'insert';
  /** Líneas que se insertan. */
  put: string[];
  /** Ámbito con nombre: `handler`, `UserCardProps`, `describe` o `describe:título`. Sin `in`: el archivo. */
  in?: string;
  /** Posición dentro del ámbito. Si son varias, en el destino deben ser el mismo sitio. */
  at?: ReplicaPosition | ReplicaPosition[];
  /** Nombres que las líneas nuevas usan y que deben existir en ese punto del destino. */
  needs?: string[];
  /** Ancla: líneas de justo encima (no cambian). */
  before?: string[];
  /** Ancla: líneas de justo debajo (no cambian). */
  after?: string[];
  /** El ancla de arriba llega al principio del archivo. */
  atStart?: boolean;
  /** El ancla de abajo llega al final del archivo. */
  atEnd?: boolean;
}

/** Cambia el bloque `find` por `put`. */
export interface ReplaceStep {
  kind: 'replace';
  find: string[];
  put: string[];
  before?: string[];
  after?: string[];
  atStart?: boolean;
  atEnd?: boolean;
}

/** Borra el bloque `find`. */
export interface DeleteStep {
  kind: 'delete';
  find: string[];
  before?: string[];
  after?: string[];
  atStart?: boolean;
  atEnd?: boolean;
  /** `true`: si el bloque no está, se sigue con los demás pasos del archivo. */
  optional?: boolean;
}

export type TextStep = InsertStep | ReplaceStep | DeleteStep;
export type ReplicaStep = ImportStep | TextStep;

/** Operación sobre una clave de un archivo JSON (package.json, tsconfig.json…). */
export type JsonOp =
  | {
      op: 'set';
      path: string[];
      value: unknown;
      /** Valor que debe tener antes. Si el destino tiene otro, no se toca. */
      was?: unknown;
      /** La clave no existía en el ejemplo: si el destino ya la tiene con otro valor, no se toca. */
      isNew?: boolean;
      /** Clave detrás de la cual se coloca una clave nueva. */
      afterKey?: string;
    }
  | { op: 'delete'; path: string[]; was?: unknown }
  | { op: 'add-item'; path: string[]; item: unknown }
  | { op: 'remove-item'; path: string[]; item: unknown };

/** El cambio de UN archivo de ejemplo y dónde se repite. */
export interface ReplicaFile {
  /** Archivo que se editó a mano. Nunca es destino. */
  example: string;
  /**
   * Dónde se repite. `{name}` es el segmento que da nombre a cada destino;
   * `*` es cualquier otro segmento que varía y `**` cualquier profundidad.
   */
  targets: string;
  /** Sangría del ejemplo, para recolocar las líneas nuevas en archivos con otra sangría. */
  indent?: string;
  /** Pasos sobre un archivo de texto (se aplican en orden). */
  steps?: ReplicaStep[];
  /** Operaciones por clave sobre un archivo JSON. */
  json?: JsonOp[];
  /** Archivo nuevo: sus líneas. Se crea en cada directorio que case con `targets`. */
  create?: string[];
}

/** Lo que exporta por defecto un script generado por `boiled mod replicate`. */
export interface Replica {
  kind: 'replica';
  /**
   * `true`: los archivos de un mismo destino van juntos; si uno no aplica,
   * los demás de ese destino tampoco se tocan. Por defecto `true` cuando hay varios.
   */
  together?: boolean;
  files: ReplicaFile[];
}

/** Qué le pasa a un destino. */
export type ReplicaStatus = 'apply' | 'done' | 'skip';

/** Resultado de aplicar el cambio de un archivo a UN destino. */
export interface FileOutcome {
  /** `apply`: cambia · `done`: ya estaba aplicado · `skip`: no aplica (no se toca). */
  status: ReplicaStatus;
  /** Texto resultante (con `\n`), solo si `status` es `apply`. */
  text?: string;
  /** Motivos concretos de un `skip`. */
  reasons: string[];
  /** Observaciones que no impiden aplicar ("nada que borrar"…). */
  notes: string[];
}
