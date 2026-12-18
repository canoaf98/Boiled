// Pruebas de las piezas pequeñas de core: eol, paths, fs, config, workspace, filter, output.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, loadConfig, resolveConfig } from './config.ts';
import { detectEol, setEol, toLf } from './eol.ts';
import { ExitCode, isUserError, NotImplementedError, UsageError, UserError } from './errors.ts';
import { createFilter, matchesFilter } from './filter.ts';
import { listDirs, parseJson, readJsonIfExists, readText, readTextIfExists } from './fs.ts';
import { EventEmitter } from 'node:events';
import { createOutput, formatTable, paint, pipeWriter, plural } from './output.ts';
import { findRoot, isInside, relPosix, resolveInside, toPosix } from './paths.ts';
import { openWorkspace } from './workspace.ts';

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'boiled-core-'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('errors', () => {
  it('cada error lleva su código de salida', () => {
    expect(new UserError('x').exitCode).toBe(ExitCode.Error);
    expect(new UserError('x', { exitCode: 9, hint: 'pista' }).hint).toBe('pista');
    expect(new UsageError('x').exitCode).toBe(ExitCode.Usage);
    expect(new NotImplementedError('new lambda').exitCode).toBe(ExitCode.NotImplemented);
    expect(isUserError(new UsageError('x'))).toBe(true);
    expect(isUserError(new Error('x'))).toBe(false);
  });
});

describe('eol', () => {
  it('detecta el fin de línea dominante', () => {
    expect(detectEol('a\nb\n')).toBe('\n');
    expect(detectEol('a\r\nb\r\n')).toBe('\r\n');
    expect(detectEol('a\r\nb\r\nc\n')).toBe('\r\n');
    expect(detectEol('sin saltos')).toBe('\n');
    expect(detectEol('sin saltos', '\r\n')).toBe('\r\n');
  });

  it('convierte sin duplicar retornos de carro', () => {
    expect(setEol('a\r\nb\nc', '\r\n')).toBe('a\r\nb\r\nc');
    expect(toLf('a\r\nb\rc')).toBe('a\nb\nc');
  });
});

describe('paths', () => {
  it('normaliza a "/"', () => {
    expect(toPosix('a\\b\\c.ts')).toBe('a/b/c.ts');
    expect(relPosix(tmp, path.join(tmp, 'lambdas', 'x', 'index.ts'))).toBe('lambdas/x/index.ts');
  });

  it('resolveInside impide salirse de la raíz', () => {
    expect(resolveInside(tmp, 'a/b.ts')).toBe(path.join(tmp, 'a', 'b.ts'));
    expect(isInside(tmp, tmp)).toBe(true);
    expect(() => resolveInside(tmp, '../fuera.ts')).toThrowError(UserError);
    expect(() => resolveInside(tmp, path.resolve(tmp, '..', 'otro'))).toThrowError(UserError);
  });

  it('findRoot sube hasta encontrar lerna.json', () => {
    const deep = path.join(tmp, 'lambdas', 'x');
    mkdirSync(deep, { recursive: true });
    expect(findRoot(deep)).toBeUndefined();
    writeFileSync(path.join(tmp, 'lerna.json'), '{}');
    expect(findRoot(deep)).toBe(tmp);
  });
});

describe('fs', () => {
  it('lee texto y JSON con errores claros', () => {
    writeFileSync(path.join(tmp, 'a.json'), '﻿{"a":1}');
    writeFileSync(path.join(tmp, 'mal.json'), '{');
    expect(readJsonIfExists(path.join(tmp, 'a.json'))).toEqual({ a: 1 });
    expect(readJsonIfExists(path.join(tmp, 'no.json'))).toBeUndefined();
    expect(readTextIfExists(path.join(tmp, 'no.txt'))).toBeUndefined();
    expect(() => readText(path.join(tmp, 'no.txt'))).toThrowError(UserError);
    expect(() => readJsonIfExists(path.join(tmp, 'mal.json'))).toThrowError(/no es JSON válido/);
    expect(() => parseJson('nope', 'x.json')).toThrowError(UserError);
  });

  it('listDirs ordena e ignora node_modules y ocultos', () => {
    for (const dir of ['b', 'a', 'node_modules', '.git']) mkdirSync(path.join(tmp, dir));
    writeFileSync(path.join(tmp, 'archivo.txt'), '');
    expect(listDirs(tmp)).toEqual(['a', 'b']);
    expect(listDirs(path.join(tmp, 'no-existe'))).toEqual([]);
  });
});

describe('config', () => {
  it('usa los valores por defecto si no hay archivo', () => {
    expect(loadConfig(tmp)).toEqual(DEFAULT_CONFIG);
  });

  it('mezcla el archivo con los valores por defecto y normaliza rutas', () => {
    writeFileSync(
      path.join(tmp, 'boiled.config.json'),
      JSON.stringify({ lambdasDir: './functions/', scope: '@acme', exclude: ['packages\\cli\\**'] }),
    );
    const config = loadConfig(tmp);
    expect(config.lambdasDir).toBe('functions');
    expect(config.scope).toBe('@acme');
    expect(config.websDir).toBe('webs');
    expect(config.exclude).toEqual(['packages/cli/**']);
  });

  it.each([
    [{ lambdasDir: '../fuera' }, /ruta relativa/],
    [{ lambdasDir: 3 }, /texto no vacío/],
    [{ scope: 'sin-arroba' }, /scope/],
    [{ handlerExport: 'no-vale' }, /identificador/],
    [{ exclude: 'x' }, /lista de globs/],
    [[], /objeto JSON/],
  ])('rechaza %j', (raw, message) => {
    expect(() => resolveConfig(raw)).toThrowError(message);
  });
});

describe('workspace', () => {
  it('encuentra la raíz desde un subdirectorio', () => {
    const deep = path.join(tmp, 'lambdas', 'x');
    mkdirSync(deep, { recursive: true });
    writeFileSync(path.join(tmp, 'lerna.json'), '{}');
    const ws = openWorkspace({ cwd: deep });
    expect(ws.root).toBe(tmp);
    expect(ws.rel(path.join(deep, 'index.ts'))).toBe('lambdas/x/index.ts');
    expect(ws.abs('lambdas', 'x')).toBe(deep);
    expect(() => ws.abs('..', 'fuera')).toThrowError(UserError);
  });

  it('respeta --root y explica cuándo no hay raíz', () => {
    expect(() => openWorkspace({ cwd: tmp, root: 'no-existe' })).toThrowError(/--root no existe/);
    expect(() => openWorkspace({ cwd: tmp })).toThrowError(/No se encontró lerna.json/);
    writeFileSync(path.join(tmp, 'lerna.json'), '{}');
    expect(openWorkspace({ cwd: os.tmpdir(), root: tmp }).root).toBe(tmp);
  });

  it('un --root que existe pero no tiene lerna.json no pasa por monorepo vacío', () => {
    // Sin raíz por encima: se explica qué debe contener --root.
    expect(() => openWorkspace({ cwd: os.tmpdir(), root: tmp })).toThrowError(/no es la raíz de un monorepo/);

    // Con la raíz por encima (--root apunta a una lambda): la pista dice cuál es.
    const deep = path.join(tmp, 'lambdas', 'x');
    mkdirSync(deep, { recursive: true });
    writeFileSync(path.join(tmp, 'lerna.json'), '{}');
    let caught: unknown;
    try {
      openWorkspace({ cwd: deep, root: '.' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UserError);
    expect((caught as UserError).message).toContain('no hay lerna.json');
    expect((caught as UserError).hint).toContain(`--root "${toPosix(tmp)}"`);
    expect(openWorkspace({ cwd: deep, root: '../..' }).root).toBe(tmp);
  });
});

describe('filter', () => {
  const handler = 'lambdas/user-create/index.ts';
  const test = 'lambdas/user-create/index.test.ts';

  it('sin patrones todo pasa', () => {
    expect(matchesFilter(handler)).toBe(true);
    expect(matchesFilter(handler, ['  '])).toBe(true);
  });

  it.each([
    ['user-*', true],
    ['user-create', true],
    ['lambdas/user-*', true],
    ['lambdas/**/index.ts', true],
    ['*.ts', true],
    ['order-*', false],
    ['webs/**', false],
    ['lambdas\\user-create', true],
  ])('el patrón %j → %j', (pattern, expected) => {
    expect(matchesFilter(handler, [pattern])).toBe(expected);
  });

  it('varios patrones se suman y "!" excluye', () => {
    const filter = createFilter(['order-*', 'user-*', '!*.test.ts']);
    expect(filter(handler)).toBe(true);
    expect(filter(test)).toBe(false);
    expect(createFilter(['!user-*'])('lambdas/order-list/index.ts')).toBe(true);
    expect(createFilter(['!user-*'])(handler)).toBe(false);
  });
});

describe('output', () => {
  function capture(json: boolean) {
    const lines = { out: '', err: '' };
    const out = createOutput({
      json,
      stdout: (text) => (lines.out += text),
      stderr: (text) => (lines.err += text),
    });
    return { out, lines };
  }

  it('print es para personas y data para --json', () => {
    const human = capture(false);
    human.out.print('hola');
    human.out.data({ a: 1 });
    human.out.warn('ojo');
    expect(human.lines).toEqual({ out: 'hola\n', err: 'ojo\n' });

    const machine = capture(true);
    machine.out.print('hola');
    machine.out.data({ a: 1 });
    expect(JSON.parse(machine.lines.out)).toEqual({ a: 1 });
  });

  it('formatTable, plural y paint', () => {
    expect(formatTable([['a', 'uno'], ['bbb', 'dos']], ['N', 'V'])).toBe('N    V\na    uno\nbbb  dos');
    expect(plural(1, 'archivo')).toBe('1 archivo');
    expect(plural(2, 'archivo')).toBe('2 archivos');
    expect(paint('x', 'red', false)).toBe('x');
    expect(paint('x', 'red', true)).toContain('\u001B[31m');
  });
});

// --- Regresiones -----------------------------------------------------------
import { symlinkSync } from 'node:fs';
import { stripBom } from './eol.ts';
import { normalizeFilterPattern, unmatchedFilters } from './filter.ts';
import { isReallyInside } from './paths.ts';
import { compileUserRegExp } from './regex.ts';

describe('output: tubería cerrada (boiled … | head)', () => {
  class FakeStream extends EventEmitter {
    written: string[] = [];
    broken = false;
    write(text: string): boolean {
      if (this.broken) {
        // Como Node: el fallo llega después, como evento 'error'.
        queueMicrotask(() => this.emit('error', Object.assign(new Error('EPIPE: broken pipe, write'), { code: 'EPIPE' })));
        return false;
      }
      this.written.push(text);
      return true;
    }
  }

  it('cuando el lector cierra la tubería deja de escribir, sin lanzar', async () => {
    const stream = new FakeStream();
    const write = pipeWriter(stream);
    write('uno\n');
    stream.broken = true;
    write('dos\n');
    await Promise.resolve();
    // A partir de aquí ni siquiera se intenta.
    stream.broken = false;
    write('tres\n');
    expect(stream.written).toEqual(['uno\n']);
  });

  it('un write que lanza por tubería cerrada también se absorbe; cualquier otro error, no', () => {
    const stream = new FakeStream();
    const write = pipeWriter(stream);
    stream.write = () => {
      throw Object.assign(new Error('write after end'), { code: 'ERR_STREAM_DESTROYED' });
    };
    expect(() => write('x\n')).not.toThrow();
    expect(() => stream.emit('error', Object.assign(new Error('disco lleno'), { code: 'ENOSPC' }))).toThrow('disco lleno');
    const other = new FakeStream();
    other.write = () => {
      throw new Error('otro fallo');
    };
    expect(() => pipeWriter(other)('x\n')).toThrow('otro fallo');
  });
});

describe('paths: enlaces que apuntan fuera de la raíz', () => {
  // Un junction no pide permisos especiales en Windows; en el resto es un symlink normal.
  const link = (target: string, from: string): void => symlinkSync(target, from, 'junction');

  it('resolveInside rechaza lo que cuelga de un enlace hacia fuera, exista o no', () => {
    const root = path.join(tmp, 'raiz');
    const outside = path.join(tmp, 'fuera');
    mkdirSync(path.join(root, 'lambdas'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'index.ts'), 'x');
    link(outside, path.join(root, 'lambdas', 'linked'));

    expect(isInside(root, path.join(root, 'lambdas/linked/index.ts'))).toBe(true); // Solo mira el texto.
    expect(isReallyInside(root, path.join(root, 'lambdas/linked/index.ts'))).toBe(false);
    expect(() => resolveInside(root, 'lambdas/linked')).toThrowError(/enlace/);
    expect(() => resolveInside(root, 'lambdas/linked/index.ts')).toThrowError(/enlace/);
    expect(() => resolveInside(root, 'lambdas/linked/nueva/carpeta/a.ts')).toThrowError(UserError);
  });

  it('acepta los enlaces que se quedan dentro y las rutas que aún no existen', () => {
    const root = path.join(tmp, 'raiz');
    mkdirSync(path.join(root, 'packages', 'shared'), { recursive: true });
    mkdirSync(path.join(root, 'node_modules'));
    link(path.join(root, 'packages', 'shared'), path.join(root, 'node_modules', 'shared'));

    expect(resolveInside(root, 'node_modules/shared/index.ts')).toBe(path.join(root, 'node_modules/shared/index.ts'));
    expect(resolveInside(root, 'lambdas/nueva/index.ts')).toBe(path.join(root, 'lambdas/nueva/index.ts'));
    expect(isReallyInside(root, root)).toBe(true);
  });

  it('una raíz que es ella misma un enlace sigue valiendo', () => {
    const real = path.join(tmp, 'real');
    mkdirSync(path.join(real, 'lambdas'), { recursive: true });
    const alias = path.join(tmp, 'alias');
    link(real, alias);
    expect(resolveInside(alias, 'lambdas/x.ts')).toBe(path.join(alias, 'lambdas/x.ts'));
  });

  it('un enlace roto no se da por bueno', () => {
    const root = path.join(tmp, 'raiz');
    mkdirSync(root);
    link(path.join(tmp, 'no-existe'), path.join(root, 'roto'));
    expect(() => resolveInside(root, 'roto/a.ts')).toThrowError(UserError);
  });
});

describe('filter: formas de escribir una ruta', () => {
  it('normaliza ./, la barra final, las barras de Windows y la ruta absoluta', () => {
    const root = path.join(tmp, 'mono');
    expect(normalizeFilterPattern('./lambdas/user-list')).toBe('lambdas/user-list');
    expect(normalizeFilterPattern('lambdas/user-list/')).toBe('lambdas/user-list');
    expect(normalizeFilterPattern('.\\lambdas\\user-list\\')).toBe('lambdas/user-list');
    expect(normalizeFilterPattern('!./lambdas/user-list/')).toBe('!lambdas/user-list');
    expect(normalizeFilterPattern(path.join(root, 'lambdas', 'user-list'), { root })).toBe('lambdas/user-list');
    expect(normalizeFilterPattern(`${path.join(root, 'lambdas', 'user-list')}${path.sep}`, { root })).toBe('lambdas/user-list');
    expect(normalizeFilterPattern(root, { root })).toBe('**');
    expect(normalizeFilterPattern('.')).toBe('**');
    expect(normalizeFilterPattern('  ')).toBe('');
  });

  it('todas esas formas filtran igual', () => {
    const root = path.join(tmp, 'mono');
    const file = 'lambdas/user-list/index.ts';
    const forms = ['lambdas/user-list', './lambdas/user-list', 'lambdas/user-list/', './lambdas/user-list/', '.\\lambdas\\user-list\\', path.join(root, 'lambdas', 'user-list'), '.'];
    for (const form of forms) {
      expect(matchesFilter(file, [form], { root }), form).toBe(true);
      if (form !== '.') expect(matchesFilter('lambdas/user-get/index.ts', [form], { root }), form).toBe(false);
    }
    expect(createFilter(['!lambdas/user-list/'])(file)).toBe(false);
  });

  it('unmatchedFilters devuelve los patrones que no encuentran nada', () => {
    const files = ['lambdas/user-list/index.ts', 'lambdas/user-get/index.ts'];
    expect(unmatchedFilters(['user-*', 'lambdas/user-list/', 'nada-*', '!otra-*', ''], files)).toEqual(['nada-*']);
  });
});

describe('BOM y expresiones regulares del usuario', () => {
  it('stripBom quita solo el BOM inicial', () => {
    expect(stripBom('﻿import x')).toBe('import x');
    expect(stripBom('import x')).toBe('import x');
  });

  it('compileUserRegExp entiende las clases Unicode', () => {
    expect(compileUserRegExp('\\p{Lu}{2}', 'g').test('const AB = 1')).toBe(true);
    expect(compileUserRegExp('\\p{L}+', 'g').exec('año')?.[0]).toBe('año');
  });

  it('un patrón que solo vale sin modo Unicode sigue funcionando', () => {
    // `\-` es un escape de adorno: el modo `u` lo rechaza, el modo clásico no.
    const regex = compileUserRegExp('a\\-b', 'g');
    expect(regex.unicode).toBe(false);
    expect(regex.test('a-b')).toBe(true);
  });

  it('una clase Unicode mal escrita es un error, no una búsqueda vacía', () => {
    expect(() => compileUserRegExp('\\p{Mayusculas}', 'g')).toThrowError(SyntaxError);
  });
});
