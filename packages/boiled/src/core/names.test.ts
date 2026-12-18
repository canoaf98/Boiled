import { describe, expect, it } from 'vitest';
import { UsageError } from './errors.ts';
import {
  assertCamelName,
  assertIdentifier,
  assertKebabName,
  assertPascalName,
  assertSafeName,
  assertUnitName,
  isIdentifier,
  isWindowsReservedName,
  splitWords,
  toCamelCase,
  toKebabCase,
  toPascalCase,
} from './names.ts';

describe('conversión de nombres', () => {
  it.each([
    ['getUserByID', ['get', 'user', 'by', 'id']],
    ['user-profile', ['user', 'profile']],
    ['HTTPServer', ['http', 'server']],
    ['user_profile v2', ['user', 'profile', 'v2']],
    ['', []],
  ])('splitWords(%j)', (input, expected) => {
    expect(splitWords(input)).toEqual(expected);
  });

  it('convierte entre estilos', () => {
    expect(toKebabCase('UserProfileCard')).toBe('user-profile-card');
    expect(toCamelCase('user-profile-card')).toBe('userProfileCard');
    expect(toPascalCase('user-profile-card')).toBe('UserProfileCard');
    expect(toPascalCase('userProfile')).toBe('UserProfile');
  });

  it('es estable al convertir dos veces', () => {
    expect(toKebabCase(toKebabCase('apiV2Client'))).toBe(toKebabCase('apiV2Client'));
  });
});

describe('validación de nombres', () => {
  it.each(['../x', 'a/b', 'a\\b', '', '  ', '.oculto', 'a b'])('assertSafeName rechaza %j', (name) => {
    expect(() => assertSafeName(name, 'lambda')).toThrowError(UsageError);
  });

  it('assertKebabName acepta kebab-case y sugiere la corrección', () => {
    expect(() => assertKebabName('user-create-2', 'lambda')).not.toThrow();
    try {
      assertKebabName('UserCreate', 'lambda');
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(UsageError);
      expect((error as UsageError).hint).toContain('user-create');
      expect((error as UsageError).exitCode).toBe(2);
    }
  });

  it('assertPascalName y assertCamelName', () => {
    expect(() => assertPascalName('UserCard', 'componente')).not.toThrow();
    expect(() => assertPascalName('userCard', 'componente')).toThrowError(/PascalCase/);
    expect(() => assertCamelName('formatDate', 'función')).not.toThrow();
    expect(() => assertCamelName('FormatDate', 'función')).toThrowError(/camelCase/);
    expect(() => assertCamelName('delete', 'función')).toThrowError(UsageError);
  });

  it('isIdentifier y assertIdentifier', () => {
    expect(isIdentifier('_privado$1')).toBe(true);
    expect(isIdentifier('1abc')).toBe(false);
    expect(isIdentifier('class')).toBe(false);
    expect(() => assertIdentifier('with-guion', 'función')).toThrowError(UsageError);
  });
});

describe('nombres reservados', () => {
  it.each(['con', 'NUL', 'Aux', 'prn', 'com1', 'LPT9', 'nul.txt', 'con.test.ts'])(
    'assertSafeName rechaza el dispositivo de Windows %j',
    (name) => {
      expect(isWindowsReservedName(name)).toBe(true);
      expect(() => assertSafeName(name, 'lambda')).toThrowError(/reservado por Windows/);
    },
  );

  it('no confunde nombres parecidos con dispositivos de Windows', () => {
    for (const name of ['console', 'com10', 'lpt', 'aux-api', 'null', 'contacto']) {
      expect(isWindowsReservedName(name)).toBe(false);
      expect(() => assertSafeName(name, 'lambda')).not.toThrow();
    }
  });

  it('assertSafeName rechaza los nombres que terminan en punto', () => {
    expect(() => assertSafeName('pagos.', 'lambda')).toThrowError(/terminar en punto/);
  });

  it('los asserts de estilo también rechazan los dispositivos de Windows', () => {
    expect(() => assertKebabName('nul', 'lambda')).toThrowError(UsageError);
    expect(() => assertPascalName('Aux', 'componente')).toThrowError(UsageError);
    expect(() => assertPascalName('Con', 'componente')).toThrowError(UsageError);
    expect(() => assertCamelName('con', 'función')).toThrowError(UsageError);
  });

  it.each(['dist', 'build', 'coverage'])('assertUnitName rechaza la carpeta ignorada %j', (name) => {
    expect(() => assertUnitName(name, 'lambda')).toThrowError(/se ignoran/);
    // Como nombre de archivo (un codemod) sí vale: lo ignorado son las carpetas.
    expect(() => assertKebabName(name, 'codemod')).not.toThrow();
  });

  it('assertUnitName acepta nombres que solo se parecen', () => {
    for (const name of ['dist-api', 'builder', 'coverage-report']) {
      expect(() => assertUnitName(name, 'lambda')).not.toThrow();
    }
  });

  it('arguments y eval no valen como identificador (modo estricto)', () => {
    expect(isIdentifier('arguments')).toBe(false);
    expect(isIdentifier('eval')).toBe(false);
    expect(() => assertCamelName('eval', 'función')).toThrowError(UsageError);
    expect(() => assertIdentifier('arguments', 'prop')).toThrowError(UsageError);
    expect(isIdentifier('evaluar')).toBe(true);
  });
});

describe('pista del error de nombre', () => {
  const hintOf = (check: () => void): string | undefined => {
    try {
      check();
    } catch (error) {
      return (error as UsageError).hint;
    }
    return expect.unreachable();
  };

  it('no sugiere el mismo nombre que acaba de rechazar', () => {
    const hint = hintOf(() => assertPascalName('1Card', 'componente'));
    expect(hint).not.toContain('"1Card"');
    expect(hint).toBe('El nombre debe empezar por una letra.');
  });

  it('no sugiere otro nombre inválido', () => {
    const hint = hintOf(() => assertKebabName('2fa', 'lambda'));
    expect(hint).not.toContain('2-fa');
    expect(hint).toBe('El nombre debe empezar por una letra.');
    expect(hintOf(() => assertCamelName('9Lives', 'función'))).toBe('El nombre debe empezar por una letra.');
    // `Delete` → `delete` es palabra reservada: tampoco se sugiere.
    expect(hintOf(() => assertCamelName('Delete', 'función'))).toBeUndefined();
  });

  it('sigue sugiriendo cuando la corrección es válida', () => {
    expect(hintOf(() => assertKebabName('UserCreate', 'lambda'))).toBe('Prueba con "user-create".');
    expect(hintOf(() => assertPascalName('user-card', 'componente'))).toBe('Prueba con "UserCard".');
    expect(hintOf(() => assertCamelName('FormatDate', 'función'))).toBe('Prueba con "formatDate".');
  });
});
