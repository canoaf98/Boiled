import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { UsageError } from './errors.ts';

/** Descripción de una opción (`--nombre`) de un comando. */
export interface OptionSpec {
  type: 'string' | 'boolean';
  /** Texto de ayuda, en español. */
  description: string;
  /** Letra corta: `short: 'i'` permite `-i`. */
  short?: string;
  /** La opción se puede repetir (`--named a --named b`). Solo para `type: 'string'`. */
  multiple?: boolean;
  /** Si falta, el CLI falla con un error de uso antes de llamar a `run`. */
  required?: boolean;
  /** Nombre del valor en la ayuda: `--from <módulo>`. */
  valueName?: string;
  /** Valor si el usuario no pasa la opción. */
  default?: string | boolean;
  /** Valores permitidos. */
  choices?: readonly string[];
}

/** Descripción de un argumento posicional (`boiled new lambda <nombre>`). */
export interface PositionalSpec {
  name: string;
  description: string;
  /** Por defecto `true`. */
  required?: boolean;
  choices?: readonly string[];
  /**
   * Admite varios valores: `new lambda a b c`. Solo puede serlo el ÚLTIMO
   * posicional. Los valores se leen con `ctx.args.rest(índice)`.
   */
  variadic?: boolean;
}

export type OptionSpecs = Readonly<Record<string, OptionSpec>>;

/**
 * Opciones transversales: las acepta CUALQUIER comando, así que un comando
 * no puede declarar una opción propia con estos nombres.
 */
export const COMMON_OPTIONS = {
  root: {
    type: 'string',
    valueName: 'dir',
    description: 'Raíz del monorepo. Por defecto se busca lerna.json hacia arriba.',
  },
  filter: {
    type: 'string',
    multiple: true,
    valueName: 'glob',
    description: 'Acota los objetivos por nombre o ruta; "!glob" excluye.',
  },
  write: {
    type: 'boolean',
    description: 'Aplica los cambios. Sin esta opción solo se muestra qué cambiaría (dry-run).',
  },
  force: {
    type: 'boolean',
    description: 'Permite sobrescribir archivos que ya existen al crear.',
  },
  summary: {
    type: 'boolean',
    description: 'Muestra solo la lista de archivos afectados, sin diffs.',
  },
  json: {
    type: 'boolean',
    description: 'Salida en JSON, pensada para otros programas.',
  },
  help: {
    type: 'boolean',
    short: 'h',
    description: 'Muestra esta ayuda.',
  },
} as const satisfies OptionSpecs;

/** Valores de las opciones transversales, ya parseados (`ctx.common`). */
export interface CommonOptions {
  root: string | undefined;
  filter: string[];
  write: boolean;
  force: boolean;
  summary: boolean;
  json: boolean;
  help: boolean;
}

type RawValue = string | boolean | (string | boolean)[] | undefined;

/**
 * Argumentos de un comando ya validados. Se lee siempre por nombre:
 *
 * @example
 * const from = ctx.args.requireString('from');
 * const nombre = ctx.args.positional(0);
 * const ignoreCase = ctx.args.flag('ignore-case');
 */
export class Args {
  readonly positionals: readonly string[];
  readonly #values: Readonly<Record<string, RawValue>>;
  readonly #positionalSpecs: readonly PositionalSpec[];
  readonly #given: ReadonlySet<string>;

  constructor(
    values: Readonly<Record<string, RawValue>>,
    positionals: readonly string[],
    positionalSpecs: readonly PositionalSpec[] = [],
    given: ReadonlySet<string> = new Set(Object.keys(values).filter((name) => values[name] !== undefined)),
  ) {
    this.#values = values;
    this.positionals = positionals;
    this.#positionalSpecs = positionalSpecs;
    this.#given = given;
  }

  /** ¿Escribió el usuario esta opción en la línea de comandos? Un valor por defecto no cuenta. */
  given(name: string): boolean {
    return this.#given.has(name);
  }

  /** ¿Pasó el usuario esta opción (o tiene valor por defecto)? */
  has(name: string): boolean {
    return this.#values[name] !== undefined;
  }

  /** Valor de una opción de texto, o `undefined` si falta. */
  string(name: string): string | undefined {
    const value = this.#values[name];
    if (Array.isArray(value)) {
      const last = value.at(-1);
      return typeof last === 'string' ? last : undefined;
    }
    return typeof value === 'string' ? value : undefined;
  }

  /** Valor de una opción de texto obligatoria. Lanza `UsageError` si falta. */
  requireString(name: string): string {
    const value = this.string(name);
    if (value === undefined) throw new UsageError(`Falta la opción --${name}.`);
    return value;
  }

  /** Todos los valores de una opción repetible (`multiple: true`). */
  list(name: string): string[] {
    const value = this.#values[name];
    if (value === undefined) return [];
    const items = Array.isArray(value) ? value : [value];
    return items.filter((item): item is string => typeof item === 'string');
  }

  /**
   * Como `list`, pero además parte cada valor por comas:
   * `--named a,b --named c` → `['a', 'b', 'c']`.
   */
  csv(name: string): string[] {
    return this.list(name)
      .flatMap((item) => item.split(','))
      .map((item) => item.trim())
      .filter((item) => item !== '');
  }

  /** Valor de una opción booleana (`false` si no se pasó). */
  flag(name: string): boolean {
    return this.#values[name] === true;
  }

  /** Valor de una opción como número entero. Lanza `UsageError` si no lo es. */
  integer(name: string): number | undefined {
    const value = this.string(name);
    if (value === undefined) return undefined;
    if (!/^-?\d+$/.test(value.trim())) {
      throw new UsageError(`--${name} debe ser un número entero (valor: "${value}").`);
    }
    return Number.parseInt(value, 10);
  }

  /** Posicional obligatorio por índice. Lanza `UsageError` si falta. */
  positional(index: number): string {
    const value = this.positionals[index];
    if (value === undefined) {
      const label = this.#positionalSpecs[index]?.name ?? `argumento ${index + 1}`;
      throw new UsageError(`Falta el argumento <${label}>.`);
    }
    return value;
  }

  /** Todos los posicionales desde `index`: los valores de un posicional `variadic`. */
  rest(index: number): string[] {
    return this.positionals.slice(index);
  }

  /** Posicional opcional por índice. */
  optionalPositional(index: number): string | undefined {
    return this.positionals[index];
  }
}

export interface ParseSpec {
  options?: OptionSpecs | undefined;
  positionals?: readonly PositionalSpec[] | undefined;
}

export interface ParsedCommandLine {
  args: Args;
  common: CommonOptions;
}

/** `--replacement` a partir de lo que cita Node: `--replacement <value>` o `-C, --context <value>`. */
function optionName(quoted: string): string {
  return /--[\w-]+/.exec(quoted)?.[0] ?? '--opcion';
}

/**
 * PowerShell 5.1 no pasa los argumentos vacíos (`--replacement ""`): Boiled
 * ve la opción sin valor, o con la siguiente opción como valor.
 */
function emptyValueHint(quoted: string): string {
  const name = optionName(quoted);
  return `Si querías un valor vacío (PowerShell quita los ""), escríbelo así: ${name}=`;
}

function translateParseError(error: unknown): UsageError {
  const message = error instanceof Error ? error.message : String(error);
  const unknown = /Unknown option '([^']+)'/.exec(message);
  if (unknown !== null) return new UsageError(`Opción desconocida: ${unknown[1]}.`);
  const missing = /Option '([^']+)' argument missing/.exec(message);
  if (missing !== null) {
    return new UsageError(`A la opción ${missing[1]} le falta su valor.`, emptyValueHint(missing[1] ?? ''));
  }
  const ambiguous = /Option '([^']+)' argument is ambiguous/.exec(message);
  if (ambiguous !== null) {
    return new UsageError(
      `El valor de ${ambiguous[1]} empieza por "-" y es ambiguo.`,
      `Escríbelo pegado con "=": ${optionName(ambiguous[1] ?? '')}=-valor. ${emptyValueHint(ambiguous[1] ?? '')}`,
    );
  }
  const noValue = /Option '([^']+)' does not take an argument/.exec(message);
  if (noValue !== null) return new UsageError(`La opción ${noValue[1]} no lleva valor.`);
  return new UsageError(`Argumentos no válidos: ${message}`);
}

/**
 * Parsea los argumentos de un comando con `node:util parseArgs`: opciones
 * transversales + las propias del comando. Valida obligatorias, `choices`
 * y el número de posicionales. Si el usuario pide `--help` no valida nada.
 */
export function parseCommandLine(argv: readonly string[], spec: ParseSpec = {}): ParsedCommandLine {
  const own = spec.options ?? {};
  const positionalSpecs = spec.positionals ?? [];
  const all: Record<string, OptionSpec> = { ...own, ...COMMON_OPTIONS };

  const config: ParseArgsOptionsConfig = {};
  for (const [name, option] of Object.entries(all)) {
    config[name] = {
      type: option.type,
      ...(option.short === undefined ? {} : { short: option.short }),
      ...(option.multiple === true ? { multiple: true } : {}),
    };
  }

  let parsed: { values: Record<string, RawValue>; positionals: string[] };
  try {
    const result = parseArgs({ args: [...argv], options: config, allowPositionals: true, strict: true });
    parsed = { values: { ...result.values } as Record<string, RawValue>, positionals: result.positionals };
  } catch (error) {
    throw translateParseError(error);
  }

  const values = parsed.values;
  const common: CommonOptions = {
    root: typeof values['root'] === 'string' ? values['root'] : undefined,
    filter: (Array.isArray(values['filter']) ? values['filter'] : []).filter(
      (item): item is string => typeof item === 'string',
    ),
    write: values['write'] === true,
    force: values['force'] === true,
    summary: values['summary'] === true,
    json: values['json'] === true,
    help: values['help'] === true,
  };

  const given = new Set(Object.keys(values).filter((name) => values[name] !== undefined));
  for (const [name, option] of Object.entries(own)) {
    if (values[name] === undefined && option.default !== undefined) values[name] = option.default;
  }
  const args = new Args(values, parsed.positionals, positionalSpecs, given);
  if (common.help) return { args, common };

  for (const [name, option] of Object.entries(own)) {
    const value = values[name];
    if (option.required === true && value === undefined) {
      throw new UsageError(`Falta la opción obligatoria --${name}.`);
    }
    if (option.choices !== undefined && value !== undefined) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (typeof item === 'string' && !option.choices.includes(item)) {
          throw new UsageError(
            `--${name} "${item}" no es válido.`,
            `Valores posibles: ${option.choices.join(', ')}.`,
          );
        }
      }
    }
  }

  const variadicIndex = positionalSpecs.findIndex((positional) => positional.variadic === true);
  if (variadicIndex !== -1 && variadicIndex !== positionalSpecs.length - 1) {
    throw new Error('Solo el último posicional puede ser variadic.');
  }
  if (variadicIndex === -1 && parsed.positionals.length > positionalSpecs.length) {
    const extra = parsed.positionals.slice(positionalSpecs.length).join(' ');
    throw new UsageError(`Sobran argumentos: ${extra}.`);
  }
  positionalSpecs.forEach((positional, index) => {
    const value = parsed.positionals[index];
    if (value === undefined) {
      if (positional.required !== false) throw new UsageError(`Falta el argumento <${positional.name}>.`);
      return;
    }
    // Un posicional variadic valida todos sus valores, no solo el primero.
    const given = positional.variadic === true ? parsed.positionals.slice(index) : [value];
    for (const item of given) {
      if (positional.choices !== undefined && !positional.choices.includes(item)) {
        throw new UsageError(
          `<${positional.name}> "${item}" no es válido.`,
          `Valores posibles: ${positional.choices.join(', ')}.`,
        );
      }
    }
  });

  return { args, common };
}
