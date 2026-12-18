import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempMonorepo, runCommand, type TempMonorepo } from '../../testing/index.ts';
import {
  addBarrelExport,
  barrelExports,
  normalizeComponentsDir,
  parseComponentProps,
} from '../../templates/react/component.ts';
import { COMPONENTS_BARREL } from '../../templates/react/web.ts';

const DIR = 'webs/admin/src/components';
const BARREL = `${DIR}/index.ts`;

let repo: TempMonorepo;
const run = (...argv: string[]) => runCommand(['new', 'component', ...argv], { cwd: repo.root });

beforeEach(() => {
  // Web `admin` con el componente `Hello` y sin barril de componentes.
  repo = createTempMonorepo({ lambdas: ['uno'], web: true });
});
afterEach(() => repo.cleanup());

describe('new component', () => {
  it('por defecto solo simula', async () => {
    const res = await run('UserCard', '--web', 'admin');
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`+ crear     ${DIR}/UserCard/UserCard.tsx`);
    expect(res.stdout).toContain(`+ crear     ${DIR}/UserCard/UserCard.test.tsx`);
    expect(res.stdout).toContain(`+ crear     ${DIR}/UserCard/index.ts`);
    expect(res.stdout).toContain('dry-run');
    expect(repo.exists(`${DIR}/UserCard`)).toBe(false);
  });

  it('con --write crea componente, prueba y barril propio', async () => {
    const res = await run('UserCard', '--web', 'admin', '--write');
    expect(res.code).toBe(0);
    expect(repo.read(`${DIR}/UserCard/UserCard.tsx`)).toBe(
      'export function UserCard() {\n  return <div data-testid="UserCard">UserCard</div>;\n}\n',
    );
    const test = repo.read(`${DIR}/UserCard/UserCard.test.tsx`);
    expect(test).toContain(`import { render, screen } from '@testing-library/react';`);
    expect(test).toContain(`import { UserCard } from './UserCard.tsx';`);
    expect(test).toContain('render(<UserCard />);');
    expect(repo.read(`${DIR}/UserCard/index.ts`)).toBe(`export { UserCard } from './UserCard.tsx';\n`);
    // La web trae su barril (lo crea webTemplate): el componente se añade a él.
    expect(repo.read(BARREL)).toContain(`export * from './UserCard/index.ts';`);
  });

  it('sin barril en la carpeta de componentes, no se inventa uno', async () => {
    const res = await run('UserCard', '--web', 'admin', '--dir', 'src/sueltos', '--write');
    expect(res.code).toBe(0);
    expect(repo.exists('webs/admin/src/sueltos/UserCard/UserCard.tsx')).toBe(true);
    expect(repo.exists('webs/admin/src/sueltos/index.ts')).toBe(false);
    expect(res.stdout).toContain('webs/admin/src/sueltos/UserCard/index.ts');
  });

  it('--props genera la interfaz tipada y la prueba pasa las obligatorias', async () => {
    const res = await run('UserCard', '--web', 'admin', '--props', 'titulo:string,contador?:number,onSave:() => void', '--write');
    expect(res.code).toBe(0);
    const component = repo.read(`${DIR}/UserCard/UserCard.tsx`);
    expect(component).toContain(
      'export interface UserCardProps {\n  titulo: string;\n  contador?: number;\n  onSave: () => void;\n}',
    );
    expect(component).toContain('export function UserCard({ titulo, contador, onSave }: UserCardProps) {');
    expect(component).toContain('{titulo}');

    const test = repo.read(`${DIR}/UserCard/UserCard.test.tsx`);
    expect(test).toContain(`titulo={'texto'}`);
    expect(test).toContain('onSave={');
    expect(test).not.toContain('contador=');
    expect(repo.read(`${DIR}/UserCard/index.ts`)).toContain(`export type { UserCardProps } from './UserCard.tsx';`);
  });

  it('admite comas dentro de tipos genéricos', async () => {
    await run('Tabla', '--web', 'admin', '--props', 'filas:Record<string, number>,orden?:[string, boolean]', '--write');
    const component = repo.read(`${DIR}/Tabla/Tabla.tsx`);
    expect(component).toContain('  filas: Record<string, number>;');
    expect(component).toContain('  orden?: [string, boolean];');
  });

  it('repetirlo no cambia nada (idempotente)', async () => {
    repo.write(BARREL, COMPONENTS_BARREL);
    const args = ['UserCard', '--web', 'admin', '--props', 'titulo:string', '--write'];
    expect((await run(...args)).code).toBe(0);
    const barrel = repo.read(BARREL);

    const again = await run(...args);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('Sin cambios');
    expect(repo.read(BARREL)).toBe(barrel);
  });

  it('no sobrescribe un componente existente salvo con --force', async () => {
    repo.write(`${DIR}/Hello/Hello.tsx`, '// mi código\n');
    const blocked = await run('Hello', '--web', 'admin', '--write');
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('--force');
    expect(repo.read(`${DIR}/Hello/Hello.tsx`)).toBe('// mi código\n');

    expect((await run('Hello', '--web', 'admin', '--write', '--force')).code).toBe(0);
    expect(repo.read(`${DIR}/Hello/Hello.tsx`)).toContain('export function Hello()');
  });

  it('si un nombre choca, no se escribe ninguno', async () => {
    repo.write(`${DIR}/Hello/Hello.tsx`, '// mi código\n');
    const res = await run('Nuevo,Hello', '--web', 'admin', '--write');
    expect(res.code).toBe(1);
    expect(repo.exists(`${DIR}/Nuevo`)).toBe(false);
  });

  describe('barril de componentes', () => {
    it('añade el export si existe src/components/index.ts', async () => {
      repo.write(BARREL, COMPONENTS_BARREL);
      const dry = await run('UserCard', '--web', 'admin');
      expect(dry.stdout).toContain(`~ modificar ${BARREL}`);
      expect(dry.stdout).toContain(`+export * from './UserCard/index.ts';`);
      expect(repo.read(BARREL)).toBe(COMPONENTS_BARREL);

      const res = await run('UserCard', '--web', 'admin', '--write');
      expect(res.code).toBe(0);
      const barrel = repo.read(BARREL);
      expect(barrel).toContain(`export * from './UserCard/index.ts';\n`);
      expect(barrel).not.toContain('export {};');
      expect(barrel.startsWith('// Barril de componentes')).toBe(true);
      expect(res.stdout).toContain(`${BARREL}  →  { UserCard }`);
    });

    it('conserva los exports que ya había y no duplica', async () => {
      repo.write(BARREL, `export { Hello } from './Hello';\nexport * from './Otro/index.ts';\n`);
      await run('Hello,UserCard', '--web', 'admin', '--write', '--force');
      expect(repo.read(BARREL)).toBe(
        `export { Hello } from './Hello';\nexport * from './Otro/index.ts';\nexport * from './UserCard/index.ts';\n`,
      );
    });

    it('repara el barril aunque el componente ya exista', async () => {
      repo.write(BARREL, COMPONENTS_BARREL);
      const res = await run('Hello', '--web', 'admin', '--write');
      expect(res.code).toBe(0);
      expect(repo.read(BARREL)).toContain(`export * from './Hello/index.ts';`);
    });

    it('conserva CRLF en el barril y en los archivos nuevos', async () => {
      repo.cleanup();
      repo = createTempMonorepo({ lambdas: ['uno'], web: true, eol: '\r\n' });
      repo.write(BARREL, `export * from './Hello/index.ts';\r\n`);
      expect((await run('UserCard', '--web', 'admin', '--props', 'titulo:string', '--write')).code).toBe(0);

      expect(repo.read(BARREL)).toBe(`export * from './Hello/index.ts';\r\nexport * from './UserCard/index.ts';\r\n`);
      const component = repo.read(`${DIR}/UserCard/UserCard.tsx`);
      expect(component).toContain('\r\n');
      expect(component.replaceAll('\r\n', '')).not.toContain('\n');

      const again = await run('UserCard', '--web', 'admin', '--props', 'titulo:string', '--write');
      expect(again.stdout).toContain('Sin cambios');
    });
  });

  describe('varios nombres', () => {
    it('crea todos y los añade al barril en orden', async () => {
      repo.write(BARREL, COMPONENTS_BARREL);
      const res = await run('Header,Footer, Sidebar', '--web', 'admin', '--props', 'titulo?:string', '--write');
      expect(res.code).toBe(0);
      for (const name of ['Header', 'Footer', 'Sidebar']) {
        expect(repo.read(`${DIR}/${name}/${name}.tsx`)).toContain(`export interface ${name}Props`);
        expect(repo.exists(`${DIR}/${name}/${name}.test.tsx`)).toBe(true);
        expect(repo.exists(`${DIR}/${name}/index.ts`)).toBe(true);
      }
      expect(repo.read(BARREL)).toContain(
        `export * from './Header/index.ts';\nexport * from './Footer/index.ts';\nexport * from './Sidebar/index.ts';\n`,
      );
    });

    it('acepta varios nombres separados por espacios (posicional variádico)', async () => {
      const res = await run('Header', 'Footer', '--web', 'admin', '--write');

      expect(res.code).toBe(0);
      expect(repo.exists('webs/admin/src/components/Header/Header.tsx')).toBe(true);
      expect(repo.exists('webs/admin/src/components/Footer/Footer.tsx')).toBe(true);
    });

    it('rechaza repetidos y comas de más', async () => {
      const repeated = await run('Header,Header', '--web', 'admin');
      expect(repeated.code).toBe(2);
      expect(repeated.stderr).toContain('repetido');
      expect((await run('Header,', '--web', 'admin')).code).toBe(2);
    });
  });

  describe('--dir', () => {
    it('cambia la carpeta de componentes', async () => {
      repo.write('webs/admin/src/widgets/index.ts', COMPONENTS_BARREL);
      const res = await run('Chart', '--web', 'admin', '--dir', './src/widgets/', '--write');
      expect(res.code).toBe(0);
      expect(repo.exists('webs/admin/src/widgets/Chart/Chart.tsx')).toBe(true);
      expect(repo.read('webs/admin/src/widgets/index.ts')).toContain(`export * from './Chart/index.ts';`);
      expect(repo.exists(`${DIR}/Chart`)).toBe(false);
    });

    it.each(['../fuera', 'src/../../x', '/abs', 'C:/abs', 'src//x', ''])('rechaza %j', async (dir) => {
      const res = await run('Chart', '--web', 'admin', `--dir=${dir}`, '--write');
      expect(res.code).toBe(2);
      expect(res.stderr).toContain('--dir');
    });
  });

  it('--json describe el plan', async () => {
    const res = await run('UserCard', '--web', 'admin', '--json');
    const data = res.json<{ dryRun: boolean; summary: { create: number }; changes: { path: string; kind: string }[] }>();
    expect(data.dryRun).toBe(true);
    expect(data.summary.create).toBe(3);
    expect(data.changes.map((change) => change.path)).toEqual([
      `${DIR}/UserCard/UserCard.tsx`,
      `${DIR}/UserCard/UserCard.test.tsx`,
      `${DIR}/UserCard/index.ts`,
      BARREL,
    ]);
  });

  it('acepta la web por nombre de paquete o por ruta', async () => {
    expect((await run('Uno', '--web', '@boiled/web-admin', '--write')).code).toBe(0);
    expect((await run('Dos', '--web', 'webs/admin', '--write')).code).toBe(0);
    expect(repo.exists(`${DIR}/Uno/Uno.tsx`)).toBe(true);
    expect(repo.exists(`${DIR}/Dos/Dos.tsx`)).toBe(true);
  });

  describe('entradas inválidas', () => {
    it.each(['userCard', 'user-card', '../Hack', 'A/B', 'A\\B', '1Uno'])('rechaza el nombre %j', async (name) => {
      const res = await run(name, '--web', 'admin', '--write');
      expect(res.code).toBe(2);
      expect(res.stderr).toContain('Error:');
    });

    it('sugiere el nombre en PascalCase', async () => {
      expect((await run('user-card', '--web', 'admin')).stderr).toContain('UserCard');
    });

    it('falla si la web no existe y lista las disponibles', async () => {
      const res = await run('UserCard', '--web', 'tienda', '--write');
      expect(res.code).toBe(1);
      expect(res.stderr).toContain('tienda');
      expect(res.stderr).toContain('admin');
    });

    it('una lambda no vale como web', async () => {
      expect((await run('UserCard', '--web', 'uno')).code).toBe(1);
    });

    it('falla sin --web o sin nombre', async () => {
      expect((await run('UserCard')).code).toBe(2);
      expect((await run('--web', 'admin')).code).toBe(2);
    });

    it.each([
      ['titulo:', 'no es válida'],
      [':string', 'no es válida'],
      ['mi-prop:string', 'no es válida'],
      ['class:string', 'no es válida'],
      ['a:string,a:number', 'repetida'],
      ['a:string,,b:number', 'sobra una coma'],
      ['a:string,', 'sobra una coma'],
      ['a:Array<string', 'falta cerrar'],
      ['a:string)', 'no cierra nada'],
      ['a:(string]', 'no cierra nada'],
      ['key:string', 'reservada por React'],
      // El tipo se copia tal cual a la interfaz: solo vale UN tipo, sin valores ni comentarios.
      ["a:string = 'x'", 'no es un tipo de TypeScript válido'],
      ['a:string = (() => { throw 1 })()', 'no es un tipo de TypeScript válido'],
      ['b:number,a:string; c: number', 'El tipo de la prop "a" no es un único tipo'],
      ['a:string // x,b:number', 'lleva un comentario'],
      ['a:string /* ,b:number */', 'lleva un comentario'],
      ['a:{ x: /* nota */ string }', 'lleva un comentario'],
      ['  ', 'vacío'],
    ])('rechaza --props %j', async (props, message) => {
      const res = await run('UserCard', '--web', 'admin', `--props=${props}`, '--write');
      expect(res.code).toBe(2);
      expect(res.stderr).toContain(message);
      expect(repo.exists(`${DIR}/UserCard`)).toBe(false);
    });
  });
});

describe('parseComponentProps', () => {
  it('sin --props no hay props', () => {
    expect(parseComponentProps(undefined)).toEqual([]);
  });

  it('el tipo por defecto es string y "=>" no descuadra los paréntesis', () => {
    expect(parseComponentProps('titulo, onPick?:(id: number, ok: boolean) => void')).toEqual([
      { name: 'titulo', type: 'string', optional: false },
      { name: 'onPick', type: '(id: number, ok: boolean) => void', optional: true },
    ]);
  });
});

describe('parseComponentProps: tipos válidos que parecen sospechosos', () => {
  it('acepta "//" y "/*" dentro de un literal, plantillas, uniones y funciones', () => {
    const props = parseComponentProps(
      'a:"//" | "/*",b?:`id-${string}`,c:(valor: Record<string, number[]>) => void,d:Array<{ id: number }>,e:keyof typeof window',
    );
    expect(props.map((prop) => prop.type)).toEqual([
      '"//" | "/*"',
      '`id-${string}`',
      '(valor: Record<string, number[]>) => void',
      'Array<{ id: number }>',
      'keyof typeof window',
    ]);
  });
});

describe('normalizeComponentsDir', () => {
  it('normaliza separadores y bordes', () => {
    expect(normalizeComponentsDir('.\\src\\ui\\')).toBe('src/ui');
    expect(normalizeComponentsDir('src/components')).toBe('src/components');
  });
});

describe('addBarrelExport', () => {
  it('es idempotente', () => {
    const once = addBarrelExport(COMPONENTS_BARREL, 'Badge');
    expect(once.endsWith(`export * from './Badge/index.ts';\n`)).toBe(true);
    expect(addBarrelExport(once, 'Badge')).toBe(once);
  });

  it('reconoce las formas habituales de exportar', () => {
    for (const line of [
      `export * from './Badge';`,
      `export { Badge } from "./Badge/Badge";`,
      `export { Badge } from './Badge/Badge.tsx';`,
      `export { default as Badge } from './Badge/index.ts';`,
    ]) {
      expect(barrelExports(`${line}\n`, 'Badge'), line).toBe(true);
    }
    // Un nombre que solo empieza igual no cuenta.
    expect(barrelExports(`export * from './BadgeList/index.ts';\n`, 'Badge')).toBe(false);
    expect(barrelExports(`// export * from './Badge';\n`, 'Badge')).toBe(false);
  });

  it('crea la primera línea en un barril vacío', () => {
    expect(addBarrelExport('', 'Badge')).toBe(`export * from './Badge/index.ts';\n`);
  });
});

describe('new component: nombres que no compilan o que el sistema no admite', () => {
  it.each(['arguments:string', 'eval:number', 'name:string,arguments?:string'])('rechaza --props %j', async (props) => {
    const res = await run('Ficha', '--web', 'admin', '--props', props, '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('--props');
    expect(repo.exists(`${DIR}/Ficha/Ficha.tsx`)).toBe(false);
  });

  it.each(['Aux', 'Con', 'Nul', 'Com1'])('rechaza el dispositivo de Windows %j', async (name) => {
    const res = await run(name, '--web', 'admin', '--write');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('reservado por Windows');
  });

  it('la pista de un nombre que empieza por dígito no repite el nombre rechazado', async () => {
    const res = await run('1Card', '--web', 'admin');
    expect(res.code).toBe(2);
    expect(res.stderr).not.toContain('Prueba con "1Card"');
    expect(res.stderr).toContain('Pista: El nombre debe empezar por una letra.');
  });
});

describe('new component: mensaje de una prop reservada', () => {
  it('explica que el nombre es una palabra reservada', async () => {
    const res = await run('Ficha', '--web', 'admin', '--props', 'arguments:string');
    expect(res.code).toBe(2);
    expect(res.stderr).toContain('"arguments" es una palabra reservada');
  });
});
