/**
 * Narrow runtime validators for protected lecturer payloads.
 *
 * The preview types mirror `backend/professor_analytics/models.py`. These
 * helpers verify the fields the dashboard renders and fail loudly on a shape
 * change; a missing required field is a contract error, never a silent default.
 */

import { StaffApiError } from './errors';

function fail(path: string, expected: string): never {
  throw new StaffApiError('contract', `Unexpected staff API payload at ${path}; expected ${expected}.`, {
    path,
  });
}

export function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(path, 'an object');
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) return fail(path, 'an array');
  return value;
}

export function asString(value: unknown, path: string): string {
  if (typeof value !== 'string') return fail(path, 'a string');
  return value;
}

export function asOptionalString(value: unknown, path: string): string | null {
  if (value === null || value === undefined) return null;
  return asString(value, path);
}

export function asNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fail(path, 'a number');
  return value;
}

export function asBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') return fail(path, 'a boolean');
  return value;
}

export function asInteger(value: unknown, path: string): number {
  const number = asNumber(value, path);
  if (!Number.isInteger(number)) return fail(path, 'an integer');
  return number;
}

export function asOptionalNumber(value: unknown, path: string): number | null {
  if (value === null || value === undefined) return null;
  return asNumber(value, path);
}

export function asCount(value: unknown, path: string): number {
  if (value === undefined) return 0;
  return asInteger(value, path);
}

export function asList<T>(value: unknown, path: string, item: (entry: unknown, itemPath: string) => T): T[] {
  return asArray(value ?? [], path).map((entry, index) => item(entry, `${path}[${index}]`));
}

export function asCountMap(value: unknown, path: string): Record<string, number> {
  const source = asObject(value ?? {}, path);
  return Object.fromEntries(
    Object.entries(source).map(([key, entry]) => [key, asInteger(entry, `${path}.${key}`)]),
  );
}
