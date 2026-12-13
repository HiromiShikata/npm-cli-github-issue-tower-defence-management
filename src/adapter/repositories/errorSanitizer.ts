import { redactSecrets } from '../../domain/services/secretRedaction';

const REDACTED_VALUE = '[REDACTED]';
const AUTHORIZATION_HEADER_PATTERN =
  /^(authorization|proxy-authorization|cookie|set-cookie)$/i;
const GITHUB_TOKEN_PATTERN =
  /(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_-]{20,}/g;
const GITHUB_TOKEN_DETECTION_PATTERN =
  /(?:ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_-]{20,}/;
const MAX_SANITIZATION_DEPTH = 12;
const sanitizedErrors = new WeakSet<Error>();

type SanitizationState = {
  seen: WeakMap<object, unknown>;
};

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;

const isAuthorizationHeader = (key: PropertyKey): boolean =>
  typeof key === 'string' && AUTHORIZATION_HEADER_PATTERN.test(key);

const hasRequestDiagnostics = (error: Error): boolean => {
  const descriptor = Object.getOwnPropertyDescriptor(error, 'request');
  if (!descriptor || !('value' in descriptor) || !isObject(descriptor.value)) {
    return false;
  }
  return (
    typeof Object.getOwnPropertyDescriptor(descriptor.value, 'url')?.value ===
      'string' &&
    typeof Object.getOwnPropertyDescriptor(descriptor.value, 'method')
      ?.value === 'string'
  );
};

const hasSensitiveData = (
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
  depth = 0,
): boolean => {
  if (typeof value === 'string') {
    return (
      redactSecrets(value) !== value ||
      GITHUB_TOKEN_DETECTION_PATTERN.test(value) ||
      value.includes('ghp_')
    );
  }
  if (!isObject(value) || depth > MAX_SANITIZATION_DEPTH) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (value instanceof Error) {
    if (redactSecrets(value.message) !== value.message) return true;
    if (
      typeof value.stack === 'string' &&
      redactSecrets(value.stack) !== value.stack
    ) {
      return true;
    }
  }
  if (
    value instanceof Headers ||
    value instanceof Request ||
    value instanceof Response
  ) {
    return true;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (isAuthorizationHeader(key)) return true;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor &&
      'value' in descriptor &&
      hasSensitiveData(descriptor.value, seen, depth + 1)
    ) {
      return true;
    }
  }
  return false;
};

const sanitizeValue = (
  value: unknown,
  state: SanitizationState,
  depth: number,
): unknown => {
  if (typeof value === 'string') return redactSecrets(value);
  if (!isObject(value)) return value;
  if (depth > MAX_SANITIZATION_DEPTH) return REDACTED_VALUE;
  if (!hasSensitiveData(value)) return value;
  if (value instanceof Headers) {
    const output: Record<string, unknown> = {};
    for (const [key, headerValue] of value.entries()) {
      if (!isAuthorizationHeader(key)) {
        output[key] = sanitizeValue(headerValue, state, depth + 1);
      }
    }
    return output;
  }
  if (value instanceof Request) {
    const headers = sanitizeValue(value.headers, state, depth + 1);
    return {
      url: value.url,
      method: value.method,
      ...(isObject(headers) && Object.keys(headers).length > 0
        ? { headers }
        : {}),
    };
  }
  if (value instanceof Response) {
    return {
      url: value.url,
      status: value.status,
      statusText: value.statusText,
      headers: sanitizeValue(value.headers, state, depth + 1),
    };
  }
  const existing = state.seen.get(value);
  if (existing !== undefined) return existing;
  const output: object =
    value instanceof Error ? new Error() : Array.isArray(value) ? [] : {};
  if (value instanceof Error) {
    Object.setPrototypeOf(output, Reflect.getPrototypeOf(value));
  }
  state.seen.set(value, output);
  for (const key of Reflect.ownKeys(value)) {
    if (isAuthorizationHeader(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) continue;
    Object.defineProperty(output, key, {
      ...descriptor,
      value: sanitizeValue(descriptor.value, state, depth + 1),
    });
  }
  return output;
};

export const sanitizeErrorForLogging = (error: unknown): unknown => {
  if (error instanceof Error && sanitizedErrors.has(error)) return error;
  if (
    !hasSensitiveData(error) &&
    !(error instanceof Error && hasRequestDiagnostics(error))
  ) {
    return error;
  }
  const sanitized = sanitizeValue(error, { seen: new WeakMap() }, 0);
  if (error instanceof Error && sanitized instanceof Error) {
    const output = new Error(redactSecrets(error.message));
    Object.setPrototypeOf(output, Reflect.getPrototypeOf(error));
    if (typeof error.stack === 'string') {
      Object.defineProperty(output, 'stack', {
        value: redactSecrets(error.stack).replace(
          GITHUB_TOKEN_PATTERN,
          REDACTED_VALUE,
        ),
        configurable: true,
        writable: true,
        enumerable: false,
      });
    }
    for (const key of Reflect.ownKeys(sanitized)) {
      if (key === 'message' || key === 'stack') continue;
      const descriptor = Object.getOwnPropertyDescriptor(sanitized, key);
      if (descriptor) Object.defineProperty(output, key, descriptor);
    }
    sanitizedErrors.add(output);
    return output;
  }
  return sanitized;
};

export const sanitizeLogArgument = (value: unknown): unknown => {
  if (value instanceof Error) return sanitizeErrorForLogging(value);
  if (typeof value === 'string') return redactSecrets(value);
  if (!isObject(value)) return value;
  return sanitizeValue(value, { seen: new WeakMap() }, 0);
};
