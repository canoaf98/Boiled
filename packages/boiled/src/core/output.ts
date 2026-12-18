/** Función que recibe texto ya terminado en salto de línea. */
export type Writer = (text: string) => void;

/**
 * Salida de un comando. La regla es sencilla:
 * - `print` es para personas: se silencia con `--json`.
 * - `data` es para máquinas: solo se emite con `--json`.
 * Un comando llama a las dos sin preguntar en qué modo está.
 */
export interface Output {
  /** `true` si el usuario pidió `--json`. */
  readonly json: boolean;
  /** `true` si se pueden usar colores ANSI. */
  readonly color: boolean;
  /** Texto para personas (stdout). No hace nada con `--json`. */
  print(text?: string): void;
  /** Resultado para máquinas (stdout, JSON). Solo se emite con `--json`. Llámalo una vez. */
  data(value: unknown): void;
  /** Aviso (stderr). Se emite siempre. */
  warn(text: string): void;
  /** Error (stderr). Se emite siempre. */
  error(text: string): void;
}

export interface OutputOptions {
  json?: boolean;
  color?: boolean;
  stdout?: Writer;
  stderr?: Writer;
}

/** Lo mínimo de `process.stdout` que necesita `pipeWriter`. */
export interface PipeStream {
  write(text: string): unknown;
  on(event: 'error', listener: (error: Error & { code?: string }) => void): unknown;
}

const CLOSED_PIPE = new Set(['EPIPE', 'EOF', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END']);

/**
 * Escritor sobre stdout o stderr que aguanta que el lector cierre la tubería
 * (`boiled … | head -3`). Sin esto, Node termina con la traza "EPIPE: broken
 * pipe". Cuando la tubería se cierra se deja de escribir, pero el comando
 * SIGUE hasta el final: con `--write` los archivos se escriben igual y el
 * código de salida es el de siempre.
 */
export function pipeWriter(stream: PipeStream): Writer {
  let closed = false;
  stream.on('error', (error) => {
    if (error.code !== undefined && CLOSED_PIPE.has(error.code)) {
      closed = true;
      return;
    }
    throw error;
  });
  return (text) => {
    if (closed) return;
    try {
      stream.write(text);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === undefined || !CLOSED_PIPE.has(code)) throw error;
      closed = true;
    }
  };
}

export function createOutput(options: OutputOptions = {}): Output {
  const json = options.json ?? false;
  const stdout = options.stdout ?? ((text) => void process.stdout.write(text));
  const stderr = options.stderr ?? ((text) => void process.stderr.write(text));
  return {
    json,
    color: options.color ?? false,
    print: (text = '') => {
      if (!json) stdout(`${text}\n`);
    },
    data: (value) => {
      if (json) stdout(`${JSON.stringify(value, null, 2)}\n`);
    },
    warn: (text) => stderr(`${text}\n`),
    error: (text) => stderr(`${text}\n`),
  };
}

const ANSI = { red: 31, green: 32, yellow: 33, cyan: 36, bold: 1, dim: 2 } as const;

/** Pinta `text` con un color ANSI si `enabled` es `true`. */
export function paint(text: string, style: keyof typeof ANSI, enabled: boolean): string {
  return enabled ? `\u001B[${ANSI[style]}m${text}\u001B[0m` : text;
}

/**
 * Alinea filas en columnas separadas por dos espacios.
 *
 * @example
 * out.print(formatTable([['user-create', 'lambdas/user-create'], ['pagos', 'lambdas/pagos']]));
 */
export function formatTable(rows: readonly (readonly string[])[], headers?: readonly string[]): string {
  const all = headers === undefined ? [...rows] : [headers, ...rows];
  const widths: number[] = [];
  for (const row of all) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length);
    });
  }
  return all
    .map((row) =>
      row
        .map((cell, index) => (index === row.length - 1 ? cell : cell.padEnd(widths[index] ?? 0)))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

/** `plural(1, 'archivo')` → `1 archivo`; `plural(3, 'archivo')` → `3 archivos`. */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}
