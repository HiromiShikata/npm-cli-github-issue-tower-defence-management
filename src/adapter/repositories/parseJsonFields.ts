export type JsonObject = Record<string, unknown>;

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseJsonObject = (text: string): JsonObject => {
  const value: unknown = JSON.parse(text);
  if (!isJsonObject(value)) {
    throw new Error('expected a JSON object');
  }
  return value;
};

export const readStringField = (object: JsonObject, key: string): string => {
  const value = object[key];
  if (typeof value !== 'string') {
    throw new Error(`expected a string for ${key}`);
  }
  return value;
};

export const readNullableStringField = (
  object: JsonObject,
  key: string,
): string | null => {
  const value = object[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw new Error(`expected a string or null for ${key}`);
  }
  return value;
};

export const readNullableNumberField = (
  object: JsonObject,
  key: string,
): number | null => {
  const value = object[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number') {
    throw new Error(`expected a number or null for ${key}`);
  }
  return value;
};
