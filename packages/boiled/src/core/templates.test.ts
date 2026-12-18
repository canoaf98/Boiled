import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from './config.ts';
import { tsMorph } from './project.ts';
import {
  COMPONENTS_BARREL,
  componentTemplate,
  lambdaTemplate,
  parseProps,
  readRootVersions,
  relativeRoot,
  sampleValue,
  webTemplate,
} from './templates.ts';

const config = { ...DEFAULT_CONFIG };

describe('templates', () => {
  it('lambdaTemplate genera handler, prueba, package.json y tsconfig', () => {
    const files = lambdaTemplate(config, 'pagos', { '@types/aws-lambda': '^8.10.165' });
    expect(files.map((file) => file.path)).toEqual([
      'lambdas/pagos/index.ts',
      'lambdas/pagos/index.test.ts',
      'lambdas/pagos/package.json',
      'lambdas/pagos/tsconfig.json',
    ]);
    expect(files[0]?.content).toContain('export const handler = async (');
    expect(files[1]?.content).toContain("import { handler } from './index.ts';");
    const pkg = JSON.parse(files[2]?.content ?? '{}');
    expect(pkg.name).toBe('@boiled/lambda-pagos');
    expect(pkg.dependencies).toEqual({ '@boiled/shared': '*' });
    expect(pkg.devDependencies).toEqual({ '@types/aws-lambda': '^8.10.165' });
    expect(pkg.scripts.test).toBe('vitest run --root ../.. lambdas/pagos/');
    expect(JSON.parse(files[3]?.content ?? '{}').extends).toBe('../../tsconfig.base.json');
    expect(files.every((file) => !file.content.includes('\r') && file.content.endsWith('\n'))).toBe(true);
  });

  it('las plantillas siguen la configuración', () => {
    const custom = { ...config, scope: '@acme', lambdasDir: 'services/fn', handlerExport: 'main' };
    const files = lambdaTemplate(custom, 'pagos');
    expect(files[0]?.path).toBe('services/fn/pagos/index.ts');
    expect(files[0]?.content).toContain("from '@acme/shared'");
    expect(files[0]?.content).toContain('export const main = async (');
    expect(JSON.parse(files[3]?.content ?? '{}').extends).toBe('../../../tsconfig.base.json');
    expect(relativeRoot('a/b/c')).toBe('../../..');
  });

  it('parseProps entiende opcionales, genéricos y funciones', () => {
    expect(parseProps(undefined)).toEqual([]);
    expect(
      parseProps(
        'label:string, count?:number,items:Record<string, number>,onClick:(a: string, b: number) => void, flag',
      ),
    ).toEqual([
      { name: 'label', type: 'string', optional: false },
      { name: 'count', type: 'number', optional: true },
      { name: 'items', type: 'Record<string, number>', optional: false },
      { name: 'onClick', type: '(a: string, b: number) => void', optional: false },
      { name: 'flag', type: 'string', optional: false },
    ]);
    expect(() => parseProps('mal-nombre:string')).toThrowError(/no es válida/);
    expect(() => parseProps('a:string,a:number')).toThrowError(/repetida/);
  });

  it('componentTemplate con y sin props', () => {
    const plain = componentTemplate(config, 'webs/admin', 'Badge');
    expect(plain.map((file) => file.path)).toEqual([
      'webs/admin/src/components/Badge/Badge.tsx',
      'webs/admin/src/components/Badge/Badge.test.tsx',
      'webs/admin/src/components/Badge/index.ts',
    ]);
    expect(plain[0]?.content).toContain('export function Badge() {');

    const withProps = componentTemplate(config, 'webs/admin', 'UserCard', parseProps('name:string,age?:number'));
    expect(withProps[0]?.content).toContain('export interface UserCardProps {\n  name: string;\n  age?: number;\n}');
    expect(withProps[0]?.content).toContain('export function UserCard({ name, age }: UserCardProps) {');
    expect(withProps[1]?.content).toContain("render(<UserCard name={'texto'} />);");
    expect(withProps[2]?.content).toContain('export type { UserCardProps }');
  });

  it('sampleValue solo usa una función o [] cuando el tipo ENTERO lo es', () => {
    const cases: [string, string][] = [
      ['string', "'texto'"],
      ['() => void', '() => undefined as never'],
      ['(a: string, b: { c: () => void }) => Promise<void>', '() => undefined as never'],
      ['<T>(valor: T) => T', '() => undefined as never'],
      ['() => string[]', '() => undefined as never'],
      ['string[]', '[]'],
      ['(string | number)[]', '[]'],
      ['Array<() => void>', '[]'],
      ['ReadonlyArray<string>', '[]'],
      // Contienen "=>" o "[]" pero NO son una función ni un array.
      ['{onClick:()=>void}', 'undefined as never'],
      ['Record<string,()=>void>', 'undefined as never'],
      ['Promise<()=>void>', 'undefined as never'],
      ['(() => void) | null', 'undefined as never'],
      ['Array<string>&{x:1}', 'undefined as never'],
      ['string[] & { x: 1 }', 'undefined as never'],
      ['Set<string>', 'undefined as never'],
      ["'a[]' | 'b'", 'undefined as never'],
    ];
    for (const [type, expected] of cases) expect(sampleValue(type), type).toBe(expected);
  });

  it('el valor de ejemplo de cada prop compila con TypeScript estricto', () => {
    const types = [
      '{onClick:()=>void}',
      'Record<string,()=>void>',
      'Promise<()=>void>',
      'Array<string>&{x:1}',
      'string[]|null',
      'ReadonlyArray<string>',
      '(a: number) => string[]',
      'readonly number[]',
      'Date',
      'boolean|undefined',
    ];
    // Proyecto en memoria con las librerías de TypeScript (Record, Promise, Array…).
    const project = new tsMorph.Project({ useInMemoryFileSystem: true, compilerOptions: { strict: true } });
    const source = types.map((type, index) => `export const v${index}: ${type} = ${sampleValue(type)};`).join('\n');
    const file = project.createSourceFile('/muestras.ts', source);
    const errors = file.getPreEmitDiagnostics().map((item) => {
      const message = item.getMessageText();
      return `línea ${item.getLineNumber()}: ${typeof message === 'string' ? message : message.getMessageText()}`;
    });
    expect(errors).toEqual([]);
  });

  it('webTemplate', () => {
    const web = webTemplate(config, 'mi-tienda', { react: '^19.3.1' });
    expect(web.map((file) => file.path)).toContain('webs/mi-tienda/src/App.test.tsx');
    const pkg = JSON.parse(web[0]?.content ?? '{}');
    expect(pkg.name).toBe('@boiled/web-mi-tienda');
    expect(pkg.dependencies).toEqual({ react: '^19.3.1', 'react-dom': '*' });
    expect(web.find((file) => file.path.endsWith('App.tsx'))?.content).toContain('<h1>MiTienda</h1>');

    // Lo que antes solo añadía `new web`: typecheck, barril y setup de pruebas.
    expect(pkg.scripts.typecheck).toBe('tsc -p tsconfig.json --noEmit');
    const tsconfig = JSON.parse(web.find((file) => file.path.endsWith('tsconfig.json'))?.content ?? '{}');
    expect(tsconfig.include).toContain('../../vitest.setup.ts');
    expect(web.at(-1)).toEqual({ path: 'webs/mi-tienda/src/components/index.ts', content: COMPONENTS_BARREL });

    const withBarrel = webTemplate(config, 'mi-tienda', {}, ['Hello', 'Badge']);
    expect(withBarrel.at(-1)?.content).toContain("export * from './Hello/index.ts';\nexport * from './Badge/index.ts';\n");
    expect(withBarrel.at(-1)?.content).not.toContain('export {};');
  });

  it('readRootVersions lee las dependencias de la raíz real', () => {
    // La raíz de este repo está cuatro niveles por encima de este archivo.
    const versions = readRootVersions(fileURLToPath(new URL('../../../../', import.meta.url)));
    expect(versions['react']).toMatch(/^\^?\d/);
    expect(readRootVersions('no-existe')).toEqual({});
  });
});
