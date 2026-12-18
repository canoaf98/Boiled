import { existsSync } from 'node:fs';
import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { findRoot, isInside } from '../core/index.ts';
import { createTempMonorepo, type TempMonorepo } from './index.ts';

const repos: TempMonorepo[] = [];
const create = (...args: Parameters<typeof createTempMonorepo>): TempMonorepo => {
  const repo = createTempMonorepo(...args);
  repos.push(repo);
  return repo;
};
afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

describe('createTempMonorepo', () => {
  it('crea un monorepo mínimo válido fuera del repo', () => {
    const repo = create();
    expect(isInside(os.tmpdir(), repo.root) || repo.root.includes('boiled-test-')).toBe(true);
    expect(isInside(process.cwd(), repo.root)).toBe(false);
    expect(findRoot(repo.path('lambdas', 'lambda-001'))).toBe(repo.root);
    expect(repo.lambdaNames).toEqual(['lambda-001', 'lambda-002']);
    for (const file of ['lerna.json', 'package.json', 'boiled.config.json', 'packages/shared/src/index.ts']) {
      expect(repo.exists(file), file).toBe(true);
    }
    expect(repo.read('lambdas/lambda-001/index.ts')).toContain('export const handler');
    expect(repo.read('lambdas/lambda-001/index.test.ts')).toContain("describe('lambda-001'");
    expect(repo.webName).toBeUndefined();
    expect(existsSync(repo.path('webs'))).toBe(false);
  });

  it('admite número de lambdas, nombres, web, CRLF, config y archivos extra', () => {
    expect(create({ lambdas: 12 }).lambdaNames.at(-1)).toBe('lambda-012');
    expect(create({ lambdas: [] }).lambdaNames).toEqual([]);

    const repo = create({
      lambdas: ['uno'],
      web: true,
      eol: '\r\n',
      config: { lambdasDir: 'functions' },
      files: { 'notas.txt': 'hola' },
    });
    expect(repo.read('functions/uno/index.ts')).toContain('\r\n');
    expect(repo.config.lambdasDir).toBe('functions');
    expect(repo.workspace.config.lambdasDir).toBe('functions');
    expect(repo.webName).toBe('admin');
    expect(repo.exists('webs/admin/src/components/Hello/Hello.tsx')).toBe(true);
    expect(repo.read('notas.txt')).toBe('hola');
  });

  it('cleanup borra todo', () => {
    const repo = createTempMonorepo();
    repo.cleanup();
    expect(existsSync(repo.root)).toBe(false);
  });

  it('write no deja salir de la raíz', () => {
    expect(() => create().write('../fuera.txt', 'x')).toThrowError(/se sale/);
  });
});
