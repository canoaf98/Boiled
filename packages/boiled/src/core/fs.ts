import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { UserError } from './errors.ts';
import { toPosix } from './paths.ts';

/** ¿Existe un archivo (no un directorio) en esa ruta? */
export function fileExists(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** ¿Existe un directorio en esa ruta? */
export function dirExists(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/** Lee un archivo de texto UTF-8. Devuelve `undefined` si no existe. */
export function readTextIfExists(filePath: string): string | undefined {
  if (!existsSync(filePath)) return undefined;
  return readFileSync(filePath, 'utf8');
}

/** Lee un archivo de texto UTF-8. Lanza `UserError` si no existe. */
export function readText(filePath: string): string {
  const text = readTextIfExists(filePath);
  if (text === undefined) throw new UserError(`No existe el archivo "${toPosix(filePath)}".`);
  return text;
}

/**
 * Parsea JSON con un mensaje de error claro. `label` es el nombre que verá
 * el usuario (normalmente la ruta del archivo).
 */
export function parseJson(text: string, label: string): unknown {
  try {
    // Un BOM al principio rompe JSON.parse; se quita antes de parsear.
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UserError(`"${toPosix(label)}" no es JSON válido: ${reason}`);
  }
}

/** Lee y parsea un archivo JSON. Devuelve `undefined` si no existe. */
export function readJsonIfExists(filePath: string): unknown {
  const text = readTextIfExists(filePath);
  return text === undefined ? undefined : parseJson(text, filePath);
}

/** ¿Es un objeto JSON "normal" (ni null ni array)? */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Nombres de los subdirectorios directos de `dirPath`, ordenados.
 * Ignora `node_modules` y los directorios ocultos. Si no existe devuelve `[]`.
 */
export function listDirs(dirPath: string): string[] {
  if (!dirExists(dirPath)) return [];
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => name !== 'node_modules' && !name.startsWith('.'))
    .sort((a, b) => a.localeCompare(b, 'en'));
}

/** Une segmentos con `path.join` y devuelve la ruta con `/`. */
export function joinPosix(...segments: string[]): string {
  return toPosix(path.join(...segments));
}
