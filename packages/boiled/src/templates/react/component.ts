// Piezas de `boiled new component` que no dependen del CLI: validar --props,
// validar --dir y añadir el export al barril de componentes.
import { parseProps, type PropSpec, toPosix, UsageError } from '../../core/index.ts';
import { createTsProject, tsMorph } from '../../core/project.ts';

const PROPS_HINT = 'Formato: nombre:tipo separadas por comas, p. ej. --props "titulo:string,contador?:number".';

// React se queda con estas dos: nunca llegan al componente como props.
const RESERVED_PROPS = new Set(['key', 'ref']);

const OPENING = '<({[';
const CLOSING = '>)}]';

/** Comprueba que los paréntesis, llaves, corchetes y `<>` de los tipos estén bien cerrados. */
function assertBalanced(text: string): void {
  const stack: string[] = [];
  let previous = '';
  for (const char of text) {
    if (OPENING.includes(char)) {
      stack.push(char);
    } else if (CLOSING.includes(char) && !(char === '>' && previous === '=')) {
      // `=>` es la flecha de una función, no cierra nada.
      const open = stack.pop();
      if (open === undefined || OPENING.indexOf(open) !== CLOSING.indexOf(char)) {
        throw new UsageError(`En --props hay un "${char}" que no cierra nada: "${text}".`, PROPS_HINT);
      }
    }
    previous = char;
  }
  const open = stack.at(-1);
  if (open !== undefined) {
    throw new UsageError(`En --props falta cerrar un "${open}": "${text}".`, PROPS_HINT);
  }
}

/**
 * Comprueba que el tipo de cada prop sea UN tipo de TypeScript y nada más.
 * El tipo se copia tal cual a la interfaz del componente: un valor por defecto
 * (`a:string = 'x'`) o un comentario darían un .tsx que no compila.
 */
function assertValidTypes(props: readonly PropSpec[]): void {
  if (props.length === 0) return;
  const { ts } = tsMorph;
  const hint = 'En --props solo va nombre:tipo. Un valor por defecto o un comentario se escriben después, a mano, en el componente.';
  // Un archivo de usar y tirar por prop, con una sola declaración: `type Prop = <tipo>;`
  const project = createTsProject({ inMemory: true });
  const scratches = props.map((prop, index) => project.createSourceFile(`/prop-${index}.ts`, `type Prop = ${prop.type}\n;`));
  const program = project.getProgram();

  props.forEach((prop, index) => {
    const scratch = scratches[index];
    if (scratch === undefined) return;
    const text = scratch.getFullText();
    const statements = scratch.getStatements();
    const [statement] = statements;
    // Un comentario se tragaría el ";" de la interfaz (//) o partiría las props (/* */).
    const hasComment =
      statement !== undefined &&
      [statement, ...statement.getDescendants()].some(
        (node) =>
          (ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []).length > 0 ||
          (ts.getTrailingCommentRanges(text, node.getEnd()) ?? []).length > 0,
      );
    if (hasComment) {
      throw new UsageError(`El tipo de la prop "${prop.name}" lleva un comentario: "${prop.type}".`, hint);
    }
    const [problem] = program.getSyntacticDiagnostics(scratch);
    if (problem !== undefined) {
      const message = problem.getMessageText();
      const reason = typeof message === 'string' ? message : message.getMessageText();
      throw new UsageError(`El tipo de la prop "${prop.name}" no es un tipo de TypeScript válido: "${prop.type}" (${reason})`, hint);
    }
    // Si sobra o falta algo (`string; b: number`), el texto no era un único tipo.
    if (statements.length !== 1 || statement === undefined || !statement.isKind(ts.SyntaxKind.TypeAliasDeclaration)) {
      throw new UsageError(`El tipo de la prop "${prop.name}" no es un único tipo de TypeScript: "${prop.type}".`, hint);
    }
  });
}

/**
 * Parsea `--props` con `parseProps` de core y añade comprobaciones que dan
 * errores más claros: símbolos sin cerrar, comas de más, props reservadas y
 * tipos que no son un tipo de TypeScript (se validan con el propio compilador).
 *
 * @example
 * parseComponentProps('titulo:string,contador?:number')
 * // [{ name: 'titulo', type: 'string', optional: false }, { name: 'contador', type: 'number', optional: true }]
 */
export function parseComponentProps(text: string | undefined): PropSpec[] {
  if (text === undefined) return [];
  if (text.trim() === '') {
    throw new UsageError('--props está vacío.', `${PROPS_HINT} Si el componente no lleva props, quita la opción.`);
  }
  assertBalanced(text);
  if (/^\s*,|,\s*$|,\s*,/.test(text)) {
    throw new UsageError(`En --props sobra una coma: "${text}".`, PROPS_HINT);
  }
  const props = parseProps(text);
  assertValidTypes(props);
  for (const prop of props) {
    if (RESERVED_PROPS.has(prop.name)) {
      throw new UsageError(
        `La prop "${prop.name}" está reservada por React y no llega al componente.`,
        'Usa otro nombre, p. ej. "id".',
      );
    }
  }
  return props;
}

/**
 * Valida el valor de `--dir` (carpeta de componentes dentro de la web) y lo
 * devuelve normalizado: con `/`, sin `./` inicial ni `/` final.
 */
export function normalizeComponentsDir(dir: string): string {
  const clean = toPosix(dir.trim()).replace(/^(\.\/)+/, '').replace(/\/+$/, '');
  const segments = clean.split('/');
  const absolute = clean.startsWith('/') || /^[A-Za-z]:/.test(clean);
  if (clean === '' || absolute || segments.some((segment) => !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(segment) || segment.includes('..'))) {
    throw new UsageError(
      `--dir "${dir}" no es válido: debe ser una ruta relativa dentro de la web, sin "..".`,
      'Ejemplo: --dir src/components',
    );
  }
  return segments.join('/');
}

// El barril de componentes vive en core (lo comparten `new web`, `demo seed` y las pruebas).
export { addComponentExport as addBarrelExport, hasComponentExport as barrelExports } from '../../core/index.ts';
