import { sanitizeLogArgument } from '../../repositories/errorSanitizer';

const sanitizedMethods = new WeakSet<object>();

export const installConsoleLogSanitizer = (
  target: Pick<Console, 'log' | 'info' | 'debug' | 'warn' | 'error'> = console,
): (() => void) => {
  const methods = ['log', 'info', 'debug', 'warn', 'error'] as const;
  const targetHasReplacedMock = methods.some((method) => {
    const descriptor = Object.getOwnPropertyDescriptor(
      target[method],
      'mockImplementation',
    );
    return Boolean(
      descriptor &&
      'value' in descriptor &&
      typeof descriptor.value === 'function',
    );
  });
  if (
    !targetHasReplacedMock &&
    methods.every((method) => sanitizedMethods.has(target[method]))
  ) {
    return (): void => undefined;
  }
  const originals = {
    log: target.log,
    info: target.info,
    debug: target.debug,
    warn: target.warn,
    error: target.error,
  };
  for (const method of methods) {
    const original = target[method];
    const sanitizedMethod: Console[typeof method] = function (
      this: typeof target,
      ...arguments_: never[]
    ): void {
      Reflect.apply(original, this, arguments_.map(sanitizeLogArgument));
    };
    sanitizedMethods.add(sanitizedMethod);
    const mockDescriptor = Object.getOwnPropertyDescriptor(original, 'mock');
    if (mockDescriptor) {
      Object.defineProperty(sanitizedMethod, 'mock', mockDescriptor);
    }
    target[method] = sanitizedMethod;
  }
  return (): void => {
    for (const method of methods) {
      target[method] = originals[method];
    }
  };
};
