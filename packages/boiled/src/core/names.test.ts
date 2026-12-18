import { describe, expect, it } from 'vitest';
import { UsageError } from './errors.ts';
import {
  assertCamelName,
  assertIdentifier,
  assertKebabName,
  assertPascalName,
  assertSafeName,
  isIdentifier,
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
