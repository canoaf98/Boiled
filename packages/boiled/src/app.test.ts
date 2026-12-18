import { describe, expect, it } from 'vitest';
import { VERSION } from './app.ts';
import type { RegistryEntry } from './commands/index.ts';
import { defineCommand, UserError } from './core/index.ts';
import { runCommand } from './testing/index.ts';

// Registro de mentira: así estas pruebas no dependen de los comandos reales.
const fake: RegistryEntry[] = [
  {
    names: ['say hello', 'say fail', 'say boom'],
    load: async () => ({
      commands: [
        defineCommand({
          name: 'say hello',
          summary: 'Saluda.',
          usage: 'say hello <nombre> [--loud]',
          positionals: [{ name: 'nombre', description: 'A quién.' }],
          options: { loud: { type: 'boolean', description: 'En mayúsculas.' } },
          writes: false,
          run(ctx) {
            const text = `hola ${ctx.args.positional(0)} desde ${ctx.cwd}`;
            ctx.out.print(ctx.args.flag('loud') ? text.toUpperCase() : text);
            ctx.out.data({ saludo: ctx.args.positional(0) });
          },
        }),
        defineCommand({
          name: 'say fail',
          summary: 'Falla.',
          usage: 'say fail',
          writes: false,
          run() {
            throw new UserError('No se pudo.', { hint: 'Prueba otra cosa.', exitCode: 5 });
          },
        }),
        defineCommand({
          name: 'say boom',
          summary: 'Revienta.',
          usage: 'say boom',
          writes: false,
          run() {
            throw new TypeError('bug');
          },
        }),
      ],
    }),
  },
  {
    names: ['count'],
    load: async () => ({
      commands: [
        defineCommand({ name: 'count', summary: 'Cuenta.', usage: 'count', writes: false, run: () => 7 }),
      ],
    }),
  },
];
const run = (argv: string[]) => runCommand(argv, { cwd: 'un/dir', registry: fake });

describe('runCli: despacho', () => {
  it('ejecuta un comando de dos palabras con sus argumentos', async () => {
    const res = await run(['say', 'hello', 'Ana', '--loud']);
    expect(res).toMatchObject({ code: 0, stdout: 'HOLA ANA DESDE UN/DIR\n', stderr: '' });
  });

  it('ejecuta un comando de una palabra y devuelve su código', async () => {
    expect((await run(['count'])).code).toBe(7);
  });

  it('--json silencia el texto y emite los datos', async () => {
    const res = await run(['say', 'hello', 'Ana', '--json']);
    expect(res.json()).toEqual({ saludo: 'Ana' });
  });
});

describe('runCli: ayuda', () => {
  it.each([[[]], [['--help']], [['-h']], [['help']]])('ayuda global con %j', async (argv) => {
    const res = await run(argv);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('yarn boiled <comando>');
    expect(res.stdout).toContain('say hello  Saluda.');
  });

  it('ayuda de grupo y de comando', async () => {
    const group = await run(['say', '--help']);
    expect(group.code).toBe(0);
    expect(group.stdout).toContain('say fail   Falla.');

    for (const argv of [
      ['say', 'hello', '--help'],
      ['help', 'say', 'hello'],
    ]) {
      const res = await run(argv);
      expect(res.code).toBe(0);
      expect(res.stdout).toContain('yarn boiled say hello <nombre> [--loud]');
    }
  });

  it('un grupo sin subcomando muestra su ayuda pero es un error de uso', async () => {
    const res = await run(['say']);
    expect(res.code).toBe(2);
    expect(res.stdout).toContain('say hello');
  });

  it('--version', async () => {
    expect((await run(['--version'])).stdout.trim()).toBe(VERSION);
  });
});

describe('runCli: errores', () => {
  it('comando o subcomando desconocido', async () => {
    const unknown = await run(['nope']);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain('Error: Comando desconocido: "nope".');
    // La pista se puede copiar tal cual en un clon limpio.
    expect(unknown.stderr).toContain('Pista: Mira los comandos disponibles con: yarn boiled --help');

    const sub = await run(['say', 'adios']);
    expect(sub.code).toBe(2);
    expect(sub.stderr).toContain('Disponibles: hello, fail, boom.');

    expect((await run(['--root', 'x', 'count'])).code).toBe(2);
  });

  it('errores de uso', async () => {
    const res = await run(['say', 'hello']);
    expect(res.code).toBe(2);
    expect(res.stderr).toBe('Error: Falta el argumento <nombre>.\n');
  });

  it('UserError: mensaje, pista y código propio, sin traza', async () => {
    const res = await run(['say', 'fail']);
    expect(res.code).toBe(5);
    expect(res.stderr).toBe('Error: No se pudo.\nPista: Prueba otra cosa.\n');
  });

  it('un bug sale con código 70 y traza', async () => {
    const res = await run(['say', 'boom']);
    expect(res.code).toBe(70);
    expect(res.stderr).toContain('Error interno');
    expect(res.stderr).toContain('TypeError: bug');
  });
});

describe('runCli: registro real', () => {
  it('la ayuda global lista todos los grupos', async () => {
    const res = await runCommand(['--help'], { cwd: 'x' });
    expect(res.code).toBe(0);
    for (const text of ['new lambda', 'list', 'find text', 'mod wrap-handler', 'demo seed']) {
      expect(res.stdout).toContain(text);
    }
  });

  it('cada comando responde a --help', async () => {
    const res = await runCommand(['mod', 'add-import', '--help'], { cwd: 'x' });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain('--module <módulo>');
  });
});
