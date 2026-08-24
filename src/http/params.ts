import { Errors } from './errors';

export function parseIdParam(params: unknown, key: string): number {
  const raw = (params as Record<string, string>)[key];
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw Errors.validation([{ field: key, issue: 'must be a positive integer' }]);
  }
  return id;
}
