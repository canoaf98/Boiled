import { describe, expect, it } from 'vitest';
import { type OptionSpecs, parseCommandLine, type PositionalSpec } from './args.ts';
import { UsageError } from './errors.ts';

const options: OptionSpecs = {
  from: { type: 'string', description: 'Origen.', required: true },
  named: { type: 'string', description: 'Nombres.', multiple: true },
  count: { type: 'string', description: 'Cantidad.', default: '150' },
  'ignore-case': { type: 'boolean', description: 'Sin mayúsculas.', short: 'i' },
  target: { type: 'string', description: 'Objetivo.', choices: ['handlers', 'tests'] },
};
const positionals: PositionalSpec[] = [
  { name: 'nombre', description: 'Nombre.' },
  { name: 'tipo', description: 'Tipo.', required: false, choices: ['a', 'b'] },
];
const parse = (argv: string[]) => parseCommandLine(argv, { options, positionals });

describe('parseCommandLine', () => {
  it('separa opciones propias, transversales y posicionales', () => {
    const { args, common } = parse([
      'hola', '--from', 'x', '--named', 'a,b', '--named', 'c', '-i',
      '--filter', 'user-*', '--filter', '!*.test.ts', '--write', '--json', '--root', 'dir',
    ]);
    expect(args.positional(0)).toBe('hola');
    expect(args.optionalPositional(1)).toBeUndefined();
    expect(args.requireString('from')).toBe('x');
    expect(args.list('named')).toEqual(['a,b', 'c']);
    expect(args.csv('named')).toEqual(['a', 'b', 'c']);
    expect(args.flag('ignore-case')).toBe(true);
    expect(args.integer('count')).toBe(150);
    expect(args.has('target')).toBe(false);
    expect(common).toEqual({
      root: 'dir',
      filter: ['user-*', '!*.test.ts'],
      write: true,
      force: false,
      summary: false,
      json: true,
      help: false,
    });
  });

  it('por defecto todo es dry-run y sin filtros', () => {
    const { common } = parse(['hola', '--from', 'x']);
    expect(common.write).toBe(false);
    expect(common.filter).toEqual([]);
  });

  it.each([
    [['hola'], /Falta la opción obligatoria --from/],
    [['--from', 'x'], /Falta el argumento <nombre>/],
    [['a', 'b', 'c', '--from', 'x'], /Sobran argumentos: c/],
    [['a', 'z', '--from', 'x'], /<tipo> "z" no es válido/],
    [['a', '--from', 'x', '--target', 'nope'], /--target "nope" no es válido/],
    [['a', '--from', 'x', '--bogus'], /Opción desconocida: --bogus/],
    [['a', '--from'], /le falta su valor/],
  ])('valida %j', (argv, message) => {
    expect(() => parse(argv)).toThrowError(message);
    expect(() => parse(argv)).toThrowError(UsageError);
  });

  it('given distingue lo que escribió el usuario de un valor por defecto', () => {
    const spec = { options: { target: { type: 'string', description: 'd', default: 'handlers' } } } as const;
    const implicit = parseCommandLine([], spec).args;
    expect(implicit.string('target')).toBe('handlers');
    expect(implicit.has('target')).toBe(true);
    expect(implicit.given('target')).toBe(false);
    expect(parseCommandLine(['--target', 'handlers'], spec).args.given('target')).toBe(true);
  });

  it('integer exige un número entero', () => {
    expect(() => parse(['a', '--from', 'x', '--count', 'muchos']).args.integer('count')).toThrowError(
      /número entero/,
    );
  });

  it('acepta valores que empiezan por "-" escritos con "="', () => {
    expect(parse(['a', '--from=-1']).args.string('from')).toBe('-1');
    expect(() => parse(['a', '--from', '-1'])).toThrowError(/ambiguo/);
  });

  it('si falta un valor, la pista explica cómo escribir uno vacío (PowerShell quita los "")', () => {
    // PowerShell 5.1 convierte `--from "" --named x` en `--from --named x`, y `--from ""` final en `--from`.
    for (const argv of [['a', '--from', '--named', 'x'], ['a', '--from']]) {
      let caught: unknown;
      try {
        parse(argv);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(UsageError);
      expect((caught as UsageError).hint).toContain('valor vacío');
      expect((caught as UsageError).hint).toContain('--from=');
    }
    // Y así escrito, el valor vacío llega.
    expect(parse(['a', '--from=']).args.string('from')).toBe('');
  });

  it('con --help no exige nada', () => {
    expect(parse(['--help']).common.help).toBe(true);
    expect(parse(['-h']).common.help).toBe(true);
  });
});
