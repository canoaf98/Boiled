// Plantillas canónicas del monorepo. Las comparten `boiled new …`,
// `boiled demo seed` y el helper de pruebas, para que todo lo generado
// tenga exactamente la misma forma.
import path from 'node:path';
import type { BoiledConfig } from './config.ts';
import { UsageError } from './errors.ts';
import { isRecord, readJsonIfExists } from './fs.ts';
import { toLf } from './eol.ts';
import { isIdentifier, toPascalCase } from './names.ts';

/** Un archivo generado: ruta relativa a la raíz (con `/`) y contenido (con LF). */
export interface TemplateFile {
  path: string;
  content: string;
}

/** Rangos de versión por dependencia, p. ej. `{ react: '^19.3.1' }`. */
export type Versions = Readonly<Record<string, string>>;

/**
 * Lee las versiones declaradas en el package.json de la raíz. Las plantillas
 * las reutilizan para que un paquete nuevo no obligue a cambiar yarn.lock.
 */
export function readRootVersions(root: string): Versions {
  const pkg = readJsonIfExists(path.join(root, 'package.json'));
  const versions: Record<string, string> = {};
  if (!isRecord(pkg)) return versions;
  for (const field of ['dependencies', 'devDependencies']) {
    const deps = pkg[field];
    if (!isRecord(deps)) continue;
    for (const [name, range] of Object.entries(deps)) {
      if (typeof range === 'string') versions[name] = range;
    }
  }
  return versions;
}

function pick(versions: Versions, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, versions[name] ?? '*']));
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Ruta relativa desde un directorio (relativo a la raíz) hasta la raíz: `lambdas/x` → `../..`. */
export function relativeRoot(relDir: string): string {
  return path.posix.relative(relDir, '') || '.';
}

function unitTsconfig(relDir: string, include: readonly string[]): string {
  return json({ extends: `${relativeRoot(relDir)}/tsconfig.base.json`, include });
}

function testScript(relDir: string): string {
  return `vitest run --root ${relativeRoot(relDir)} ${relDir}/`;
}

/** Nombre de paquete de una lambda: `@scope/lambda-<nombre>`. */
export function lambdaPackageName(config: BoiledConfig, name: string): string {
  return `${config.scope}/lambda-${name}`;
}

/** Nombre de paquete de una web: `@scope/web-<nombre>`. */
export function webPackageName(config: BoiledConfig, name: string): string {
  return `${config.scope}/web-${name}`;
}

/**
 * Archivos de una lambda nueva: handler, pruebas, package.json y tsconfig.
 * `name` debe venir ya validado (kebab-case).
 */
export function lambdaTemplate(config: BoiledConfig, name: string, versions: Versions = {}): TemplateFile[] {
  const dir = `${config.lambdasDir}/${name}`;
  const shared = `${config.scope}/shared`;
  const handlerModule = `./${config.handlerFile}`;

  const handler = `import type { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { jsonResponse } from '${shared}';

// Punto de entrada de la lambda "${name}".
export const ${config.handlerExport} = async (
  event: APIGatewayProxyEvent,
): Promise<APIGatewayProxyResult> => {
  return jsonResponse(200, { lambda: '${name}', path: event.path });
};
`;

  const test = `import { describe, expect, it } from 'vitest';
import { createApiEvent } from '${shared}';
import { ${config.handlerExport} } from '${handlerModule}';

describe('${name}', () => {
  it('responde 200', async () => {
    const res = await ${config.handlerExport}(createApiEvent({ path: '/${name}' }));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ lambda: '${name}', path: '/${name}' });
  });
});
`;

  const pkg = json({
    name: lambdaPackageName(config, name),
    version: '0.0.0',
    private: true,
    type: 'module',
    main: config.handlerFile,
    scripts: { typecheck: UNIT_TYPECHECK_SCRIPT, test: testScript(dir) },
    dependencies: { [shared]: '*' },
    devDependencies: pick(versions, ['@types/aws-lambda']),
  });

  return [
    { path: `${dir}/${config.handlerFile}`, content: handler },
    { path: `${dir}/${config.testFile}`, content: test },
    { path: `${dir}/package.json`, content: pkg },
    { path: `${dir}/tsconfig.json`, content: unitTsconfig(dir, ['.']) },
  ];
}

/** Una prop de un componente: `label: string` o `count?: number`. */
export interface PropSpec {
  name: string;
  type: string;
  optional: boolean;
}

/**
 * Parsea el valor de `--props`: `"label:string,count?:number"`.
 * Las comas dentro de `<>`, `()`, `{}` o `[]` no separan props.
 */
export function parseProps(text: string | undefined): PropSpec[] {
  if (text === undefined || text.trim() === '') return [];
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if ('<({['.includes(char)) depth += 1;
    if ('>)}]'.includes(char) && depth > 0 && !current.endsWith('=')) depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);

  const props: PropSpec[] = [];
  for (const part of parts.map((item) => item.trim()).filter((item) => item !== '')) {
    const colon = part.indexOf(':');
    const rawName = (colon === -1 ? part : part.slice(0, colon)).trim();
    const type = colon === -1 ? 'string' : part.slice(colon + 1).trim();
    const optional = rawName.endsWith('?');
    const name = optional ? rawName.slice(0, -1).trim() : rawName;
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !isIdentifier(name)) {
      // Tiene forma de nombre, pero el lenguaje se lo reserva: el componente no compilaría.
      throw new UsageError(
        `La prop "${part}" no es válida: "${name}" es una palabra reservada de TypeScript y no vale como nombre de variable.`,
        'Elige otro nombre para la prop en --props.',
      );
    }
    if (!isIdentifier(name) || type === '') {
      throw new UsageError(
        `La prop "${part}" no es válida.`,
        'Formato: nombre:tipo separadas por comas, p. ej. --props "label:string,count?:number".',
      );
    }
    if (props.some((prop) => prop.name === name)) {
      throw new UsageError(`La prop "${name}" está repetida.`);
    }
    props.push({ name, type, optional });
  }
  return props;
}

/** Valor de ejemplo para una prop obligatoria en la prueba generada. */
export function sampleValue(type: string): string {
  const clean = type.trim();
  if (clean === 'string') return `'texto'`;
  if (clean === 'number') return '1';
  if (clean === 'boolean') return 'true';
  if (isFunctionType(clean)) return '() => undefined as never';
  if (isArrayType(clean)) return '[]';
  // Tipo desconocido: la prueba compila, pero conviene poner un valor real.
  return 'undefined as never';
}

const OPENERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '<': '>' };

/**
 * Posición del cierre que empareja con el paréntesis, corchete, llave o `<`
 * que hay en `start`. Devuelve -1 si no cierra. La flecha `=>` no cuenta como `>`.
 */
function matchingClose(type: string, start: number): number {
  const stack: string[] = [];
  for (let index = start; index < type.length; index += 1) {
    const char = type[index] ?? '';
    if (char === "'" || char === '"' || char === '`') {
      // Un literal de texto ('a|b') se salta entero.
      const end = type.indexOf(char, index + 1);
      if (end === -1) return -1;
      index = end;
    } else if (char === '=' && type[index + 1] === '>') {
      index += 1;
    } else if (OPENERS[char] !== undefined) {
      stack.push(OPENERS[char]);
    } else if (char === stack.at(-1)) {
      stack.pop();
      if (stack.length === 0) return index;
    }
  }
  return -1;
}

/** ¿Hay alguno de los operadores `|`, `&`, `=>` o `?` fuera de paréntesis, llaves, corchetes y `<>`? */
function hasTopLevelOperator(type: string): boolean {
  for (let index = 0; index < type.length; index += 1) {
    const char = type[index] ?? '';
    if (OPENERS[char] !== undefined || char === "'" || char === '"' || char === '`') {
      const end = OPENERS[char] === undefined ? type.indexOf(char, index + 1) : matchingClose(type, index);
      if (end === -1) return true; // Mal formado: mejor no adivinar.
      index = end;
    } else if (char === '|' || char === '&' || char === '?' || (char === '=' && type[index + 1] === '>')) {
      return true;
    }
  }
  return false;
}

/** ¿El tipo ENTERO es una función? `(a: string) => void` sí; `{ onClick: () => void }` o `(() => void) | null` no. */
function isFunctionType(type: string): boolean {
  let rest = type;
  if (rest.startsWith('<')) {
    // Función genérica: <T>(valor: T) => T
    const close = matchingClose(rest, 0);
    if (close === -1) return false;
    rest = rest.slice(close + 1).trimStart();
  }
  if (!rest.startsWith('(')) return false;
  const close = matchingClose(rest, 0);
  return close !== -1 && rest.slice(close + 1).trimStart().startsWith('=>');
}

/** ¿El tipo ENTERO es un array? `string[]` y `Array<string>` sí; `string[] | null` o `Array<string> & { x: 1 }` no. */
function isArrayType(type: string): boolean {
  const generic = /^(?:Readonly)?Array\s*</.exec(type);
  if (generic !== null) return matchingClose(type, generic[0].length - 1) === type.length - 1;
  return type.endsWith('[]') && !/^(?:keyof|typeof|infer|unique)\b/.test(type) && !hasTopLevelOperator(type);
}

/**
 * Archivos de un componente funcional de React dentro de una web:
 * `<Nombre>/<Nombre>.tsx`, su prueba y un `index.ts` que lo reexporta.
 * `webDir` es la ruta de la web relativa a la raíz; `name` va en PascalCase.
 */
export function componentTemplate(
  config: BoiledConfig,
  webDir: string,
  name: string,
  props: readonly PropSpec[] = [],
): TemplateFile[] {
  const dir = `${webDir}/${config.componentsDir}/${name}`;
  const propsName = `${name}Props`;
  const hasProps = props.length > 0;

  const propsInterface = hasProps
    ? `export interface ${propsName} {\n${props
        .map((prop) => `  ${prop.name}${prop.optional ? '?' : ''}: ${prop.type};`)
        .join('\n')}\n}\n\n`
    : '';
  const params = hasProps ? `{ ${props.map((prop) => prop.name).join(', ')} }: ${propsName}` : '';
  const firstText = props.find((prop) => ['string', 'number'].includes(prop.type.trim()));
  const body = firstText === undefined ? name : `{${firstText.name}}`;

  const component = `${propsInterface}export function ${name}(${params}) {
  return <div data-testid="${name}">${body}</div>;
}
`;

  const attrs = props
    .filter((prop) => !prop.optional)
    .map((prop) => ` ${prop.name}={${sampleValue(prop.type)}}`)
    .join('');
  const test = `import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ${name} } from './${name}.tsx';

describe('${name}', () => {
  it('se renderiza', () => {
    render(<${name}${attrs} />);

    expect(screen.getByTestId('${name}')).toBeInTheDocument();
  });
});
`;

  const exports = hasProps
    ? `export { ${name} } from './${name}.tsx';\nexport type { ${propsName} } from './${name}.tsx';\n`
    : `export { ${name} } from './${name}.tsx';\n`;

  return [
    { path: `${dir}/${name}.tsx`, content: component },
    { path: `${dir}/${name}.test.tsx`, content: test },
    { path: `${dir}/index.ts`, content: exports },
  ];
}

/** Script que comprueba los tipos de una lambda o web sin generar archivos (lo usa `lerna run typecheck`). */
export const UNIT_TYPECHECK_SCRIPT = 'tsc -p tsconfig.json --noEmit';

/** Preparación de las pruebas de React, en la raíz del monorepo (ver vitest.config.ts). */
export const TEST_SETUP_FILE = 'vitest.setup.ts';

/** Contenido inicial del barril de componentes (`src/components/index.ts`). */
export const COMPONENTS_BARREL = `// Barril de componentes: reexporta cada componente para importarlo desde un solo sitio.
// \`boiled new component\` añade aquí una línea por cada componente nuevo.
export {};
`;

/** Ruta (relativa a la raíz) del barril de componentes de una web. */
export function componentsBarrelPath(webDir: string, componentsDir: string): string {
  return `${webDir}/${componentsDir}/index.ts`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** ¿Reexporta ya el barril el componente `name`? Acepta `./X`, `./X/index.ts` y `./X/X.tsx`. */
export function hasComponentExport(barrel: string, name: string): boolean {
  const id = escapeRegExp(name);
  const pattern = new RegExp(`^\\s*export\\b[^\\n]*\\bfrom\\s+['"]\\./${id}(/(index|${id})(\\.tsx?|\\.js)?)?['"]`, 'm');
  return pattern.test(toLf(barrel));
}

/**
 * Añade al barril `export * from './<Nombre>/index.ts';`. Es idempotente: si
 * el componente ya se exporta, devuelve el texto sin tocar. Trabaja con LF
 * (el plan de cambios devuelve el archivo a su fin de línea original).
 */
export function addComponentExport(barrel: string, name: string): string {
  if (hasComponentExport(barrel, name)) return barrel;
  // El `export {};` inicial solo existe para que el barril vacío sea un módulo.
  const lines = toLf(barrel)
    .split('\n')
    .filter((line) => line.trim() !== 'export {};');
  while (lines.at(-1)?.trim() === '') lines.pop();
  lines.push(`export * from './${name}/index.ts';`);
  return `${lines.join('\n')}\n`;
}

/** Añade varios componentes al barril, en orden. */
export function withComponentExports(barrel: string, names: readonly string[]): string {
  return names.reduce(addComponentExport, barrel);
}

/**
 * Archivos de una web nueva (React + Vite). `name` va en kebab-case.
 * `components` son los componentes que el barril debe reexportar desde el
 * principio (sus archivos los genera `componentTemplate`).
 */
export function webTemplate(
  config: BoiledConfig,
  name: string,
  versions: Versions = {},
  components: readonly string[] = [],
): TemplateFile[] {
  const dir = `${config.websDir}/${name}`;
  const title = toPascalCase(name);

  const pkg = json({
    name: webPackageName(config, name),
    version: '0.0.0',
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'vite build',
      preview: 'vite preview',
      typecheck: UNIT_TYPECHECK_SCRIPT,
      test: testScript(dir),
    },
    dependencies: pick(versions, ['react', 'react-dom']),
    devDependencies: pick(versions, ['@types/react', '@types/react-dom', '@vitejs/plugin-react', 'vite']),
  });

  const html = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

  const viteConfig = `import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
});
`;

  const main = `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';

const root = document.getElementById('root');
if (root === null) throw new Error('Falta el elemento #root en index.html.');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`;

  const app = `export function App() {
  return (
    <main>
      <h1>${title}</h1>
    </main>
  );
}
`;

  const appTest = `import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';

describe('App', () => {
  it('muestra el título', () => {
    render(<App />);

    expect(screen.getByRole('heading', { name: '${title}' })).toBeInTheDocument();
  });
});
`;

  return [
    { path: `${dir}/package.json`, content: pkg },
    // El setup de pruebas de la raíz declara los matchers de DOM (`toBeInTheDocument`…):
    // sin él, el typecheck propio de la web no los reconocería en los *.test.tsx.
    {
      path: `${dir}/tsconfig.json`,
      content: unitTsconfig(dir, ['src', 'vite.config.ts', `${relativeRoot(dir)}/${TEST_SETUP_FILE}`]),
    },
    { path: `${dir}/vite.config.ts`, content: viteConfig },
    { path: `${dir}/index.html`, content: html },
    { path: `${dir}/src/main.tsx`, content: main },
    { path: `${dir}/src/App.tsx`, content: app },
    { path: `${dir}/src/App.test.tsx`, content: appTest },
    { path: `${dir}/src/vite-env.d.ts`, content: '/// <reference types="vite/client" />\n' },
    { path: componentsBarrelPath(dir, config.componentsDir), content: withComponentExports(COMPONENTS_BARREL, components) },
  ];
}
