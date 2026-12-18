import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserError } from './errors.ts';
import { ChangePlan, describeSummary } from './plan.ts';

let root: string;
const disk = (relPath: string): string => readFileSync(path.join(root, relPath), 'utf8');

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'boiled-plan-'));
  writeFileSync(path.join(root, 'lf.ts'), 'const a = 1;\nconst b = 2;\n');
  writeFileSync(path.join(root, 'crlf.ts'), 'const a = 1;\r\nconst b = 2;\r\n');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('ChangePlan: dry-run', () => {
  it('no toca el disco hasta apply()', () => {
    const plan = new ChangePlan(root);
    plan.create('nuevo/a.ts', 'export {};\n');
    plan.update('lf.ts', (text) => text.replace('1', '10'));
    plan.delete('crlf.ts');

    expect(existsSync(path.join(root, 'nuevo/a.ts'))).toBe(false);
    expect(disk('lf.ts')).toContain('= 1;');
    expect(plan.summary()).toEqual({ create: 1, modify: 1, delete: 1, conflict: 0, skip: 0 });
    expect(plan.changes().map((change) => `${change.kind} ${change.path}`)).toEqual([
      'create nuevo/a.ts',
      'modify lf.ts',
      'delete crlf.ts',
    ]);
  });

  it('render muestra la lista y un diff unificado', () => {
    const plan = new ChangePlan(root);
    plan.update('lf.ts', (text) => text.replace('const a = 1;', 'const a = 10;'));
    plan.create('nuevo.ts', 'export {};\n');
    const text = plan.render();

    expect(text).toContain('~ modificar lf.ts');
    expect(text).toContain('--- a/lf.ts');
    expect(text).toContain('+++ b/lf.ts');
    expect(text).toContain('-const a = 1;');
    expect(text).toContain('+const a = 10;');
    expect(text).toContain('+ crear     nuevo.ts');
    expect(text).toContain('--- /dev/null');
    expect(text).not.toContain('====');
    expect(text).not.toContain('\r');
  });

  it('render admite resumen y límite de diffs', () => {
    const plan = new ChangePlan(root);
    plan.create('a.ts', 'a\n');
    plan.create('b.ts', 'b\n');
    expect(plan.render({ summaryOnly: true })).toBe('+ crear     a.ts\n+ crear     b.ts');
    expect(plan.render({ maxDiffs: 1 })).toContain('(1 diff sin mostrar');
  });

  it('toJSON incluye resumen y diffs', () => {
    const plan = new ChangePlan(root);
    plan.create('a.ts', 'a\n');
    const json = plan.toJSON();
    expect(json.summary.create).toBe(1);
    expect(json.changes[0]).toMatchObject({ kind: 'create', path: 'a.ts' });
    expect(json.changes[0]?.diff).toContain('+a');
  });
});

describe('ChangePlan: apply', () => {
  it('crea directorios, escribe y deja el plan vacío', () => {
    const plan = new ChangePlan(root);
    plan.create('a/b/c.ts', 'export {};\n');
    plan.delete('lf.ts');
    expect(plan.apply()).toMatchObject({ create: 1, delete: 1 });
    expect(disk('a/b/c.ts')).toBe('export {};\n');
    expect(existsSync(path.join(root, 'lf.ts'))).toBe(false);
    expect(plan.isEmpty()).toBe(true);
  });

  it('preserva CRLF al modificar y usa LF en archivos nuevos', () => {
    const plan = new ChangePlan(root);
    plan.update('crlf.ts', (text) => text.replace('const b = 2;', 'const b = 2;\nconst c = 3;'));
    plan.modify('lf.ts', 'const a = 1;\r\nconst z = 0;\r\n');
    plan.create('nuevo.ts', 'x\r\ny\r\n');
    plan.create('windows.ts', 'x\ny\n', { eol: '\r\n' });
    plan.apply();

    expect(disk('crlf.ts')).toBe('const a = 1;\r\nconst b = 2;\r\nconst c = 3;\r\n');
    expect(disk('lf.ts')).toBe('const a = 1;\nconst z = 0;\n');
    expect(disk('nuevo.ts')).toBe('x\ny\n');
    expect(disk('windows.ts')).toBe('x\r\ny\r\n');
  });

  it('con LF y CRLF mezclados cada línea intacta conserva su fin de línea', () => {
    // Dominan los CRLF; la línea "lf suelto" termina solo en LF.
    writeFileSync(path.join(root, 'mixto.ts'), 'const a = 1;\r\n// lf suelto\n// otra\r\nconst z = 9;\r\n');
    const plan = new ChangePlan(root);
    // El codemod (como ts-morph) trabaja con el texto y devuelve LF en lo que inserta.
    plan.update('mixto.ts', (text) => text.replace('const a = 1;', 'import x from "x";\nconst a = 2;'));

    const [change] = plan.changes();
    // Lo que enseña el dry-run: solo las líneas que cambian de verdad.
    const touched = plan.diff(change!).split('\n').filter((line) => /^[+-][^+-]/.test(line));
    expect(touched).toEqual(['-const a = 1;', '+import x from "x";', '+const a = 2;']);

    plan.apply();
    expect(disk('mixto.ts')).toBe('import x from "x";\r\nconst a = 2;\r\n// lf suelto\n// otra\r\nconst z = 9;\r\n');

    // Un cambio que no altera nada sigue sin contar (idempotencia).
    const again = new ChangePlan(root);
    expect(again.update('mixto.ts', (text) => text)).toBe(false);
    expect(again.modify('mixto.ts', disk('mixto.ts').replaceAll('\r\n', '\n'))).toBe(false);
  });

  it('preserva el BOM de un archivo existente', () => {
    writeFileSync(path.join(root, 'bom.ts'), '﻿const a = 1;\n');
    const plan = new ChangePlan(root);
    plan.modify('bom.ts', 'const a = 2;\n');
    plan.apply();
    expect(disk('bom.ts')).toBe('﻿const a = 2;\n');
  });
});

describe('ChangePlan: idempotencia', () => {
  it('un cambio que deja el archivo igual no cuenta', () => {
    const plan = new ChangePlan(root);
    expect(plan.modify('lf.ts', 'const a = 1;\nconst b = 2;\n')).toBe(false);
    expect(plan.modify('crlf.ts', 'const a = 1;\nconst b = 2;\n')).toBe(false);
    expect(plan.update('lf.ts', (text) => text)).toBe(false);
    expect(plan.create('lf.ts', 'const a = 1;\nconst b = 2;\n')).toBe('unchanged');
    expect(plan.delete('no-existe.ts')).toBe(false);
    expect(plan.isEmpty()).toBe(true);
  });

  it('deshacer un cambio lo elimina del plan', () => {
    const plan = new ChangePlan(root);
    plan.update('lf.ts', (text) => text.replace('1', '9'));
    plan.update('lf.ts', (text) => text.replace('9', '1'));
    expect(plan.isEmpty()).toBe(true);
  });

  it('read ve los cambios pendientes, así los pasos se encadenan', () => {
    const plan = new ChangePlan(root);
    plan.create('a.ts', 'uno\n');
    expect(plan.read('a.ts')).toBe('uno\n');
    expect(plan.exists('a.ts')).toBe(true);
    plan.update('a.ts', (text) => text + 'dos\n');
    plan.delete('lf.ts');
    expect(plan.exists('lf.ts')).toBe(false);
    expect(plan.changes()).toHaveLength(2);
    expect(plan.changes()[0]?.after).toBe('uno\ndos\n');
  });
});

describe('ChangePlan: crear sobre archivos existentes', () => {
  it('sin --force es un conflicto y apply no escribe NADA', () => {
    const plan = new ChangePlan(root);
    plan.create('otro.ts', 'x\n');
    expect(plan.create('lf.ts', 'distinto\n')).toBe('conflict');
    expect(plan.conflicts().map((change) => change.path)).toEqual(['lf.ts']);
    expect(plan.render()).toContain('! conflicto lf.ts (ya existe; usa --force');
    expect(() => plan.apply()).toThrowError(UserError);
    expect(existsSync(path.join(root, 'otro.ts'))).toBe(false);
    expect(disk('lf.ts')).toContain('const a = 1;');
  });

  it('con --force sobrescribe', () => {
    const plan = new ChangePlan(root, { force: true });
    expect(plan.create('lf.ts', 'distinto\n')).toBe('modify');
    plan.apply();
    expect(disk('lf.ts')).toBe('distinto\n');
  });

  it("ifExists: 'skip' lo omite sin error", () => {
    const plan = new ChangePlan(root);
    expect(plan.create('lf.ts', 'distinto\n', { ifExists: 'skip' })).toBe('skip');
    plan.create('nuevo.ts', 'x\n');
    expect(plan.apply()).toMatchObject({ create: 1, skip: 1 });
    expect(disk('lf.ts')).toContain('const a = 1;');
  });

  it('upsert crea o modifica sin conflictos', () => {
    const plan = new ChangePlan(root);
    expect(plan.upsert('lf.ts', 'nuevo\n')).toBe(true);
    expect(plan.upsert('indice.ts', 'export {};\n')).toBe(true);
    expect(plan.upsert('indice.ts', 'export {};\n')).toBe(false);
    expect(plan.summary()).toMatchObject({ create: 1, modify: 1, conflict: 0 });
  });
});

describe('ChangePlan: seguridad', () => {
  it('rechaza rutas fuera de la raíz y modificar lo que no existe', () => {
    const plan = new ChangePlan(root);
    expect(() => plan.create('../fuera.ts', 'x')).toThrowError(/se sale/);
    expect(() => plan.modify('no-existe.ts', 'x')).toThrowError(/no existe/);
    expect(() => plan.update('no-existe.ts', (text) => text)).toThrowError(/no existe/);
  });

  it('acepta rutas absolutas dentro de la raíz y las devuelve con "/"', () => {
    const plan = new ChangePlan(root);
    plan.create(path.join(root, 'sub', 'a.ts'), 'x\n');
    expect(plan.changes()[0]?.path).toBe('sub/a.ts');
  });
});

describe('describeSummary', () => {
  it('resume en una frase', () => {
    expect(describeSummary({ create: 2, modify: 1, delete: 0, conflict: 0, skip: 0 })).toBe('2 creados, 1 modificado');
    expect(describeSummary({ create: 0, modify: 0, delete: 0, conflict: 0, skip: 0 })).toBe('sin cambios');
  });
});
