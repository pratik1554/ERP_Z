import { v7 as uuidv7, validate as isUuid } from 'uuid';

export function newId(): string {
  return uuidv7();
}

export function parseUuid(value: string): string {
  if (!isUuid(value)) {
    throw new Error('Expected a valid UUID');
  }
  return value;
}
