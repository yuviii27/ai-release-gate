import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function readText(path) {
  return readFile(path, 'utf8');
}

export async function writeJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}

export async function writeText(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

export async function exists(path) {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}
