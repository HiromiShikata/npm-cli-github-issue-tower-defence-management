import { INBOUND_TRIAGE_CRITERIA_MAX_BYTES } from '../../../domain/services/inboundMessage/inboundTriage';
import { createInboundCriteriaTextLoader } from './inboundCriteriaTextLoader';

const input = (
  overrides: Partial<
    Parameters<typeof createInboundCriteriaTextLoader>[0]
  > = {},
) => {
  const readCriteriaFile = jest
    .fn<string, [string]>()
    .mockReturnValue('reloaded criteria');
  const logError = jest.fn<void, [string]>();
  const loader = createInboundCriteriaTextLoader({
    projectCode: 'umino',
    criteriaFilePath: '/criteria/triage.md',
    initialText: 'initial criteria',
    readCriteriaFile,
    logError,
    ...overrides,
  });
  return { loader, readCriteriaFile, logError };
};

describe('createInboundCriteriaTextLoader', () => {
  it('loads current criteria on every call', () => {
    const { loader, readCriteriaFile } = input();
    readCriteriaFile
      .mockReturnValueOnce('criteria v1')
      .mockReturnValueOnce('criteria v2');

    expect(loader()).toBe('criteria v1');
    expect(loader()).toBe('criteria v2');
    expect(readCriteriaFile).toHaveBeenCalledTimes(2);
    expect(readCriteriaFile).toHaveBeenNthCalledWith(1, '/criteria/triage.md');
    expect(readCriteriaFile).toHaveBeenNthCalledWith(2, '/criteria/triage.md');
  });

  it.each([
    {
      name: 'a read failure',
      configure: (read: jest.Mock) =>
        read.mockImplementation(() => {
          throw new Error('EACCES');
        }),
      reason: 'read',
    },
    {
      name: 'empty text',
      configure: (read: jest.Mock) => read.mockReturnValue(''),
      reason: 'empty',
    },
    {
      name: 'text over the byte limit',
      configure: (read: jest.Mock) =>
        read.mockReturnValue('x'.repeat(INBOUND_TRIAGE_CRITERIA_MAX_BYTES + 1)),
      reason: 'byte',
    },
  ])(
    'falls back to the last good text after $name and logs the reason',
    ({ configure, reason }) => {
      const { loader, readCriteriaFile, logError } = input();
      readCriteriaFile.mockReturnValueOnce('good criteria');
      configure(readCriteriaFile);

      expect(loader()).toBe('good criteria');
      expect(loader()).toBe('good criteria');
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logError.mock.calls[0][0]).toEqual(
        expect.stringContaining('umino'),
      );
      expect(logError.mock.calls[0][0]).toEqual(
        expect.stringContaining('/criteria/triage.md'),
      );
      expect(logError.mock.calls[0][0].toLowerCase()).toEqual(
        expect.stringContaining(reason),
      );
    },
  );

  it('falls back to initialText when the first reload fails', () => {
    const readCriteriaFile = jest.fn().mockImplementation(() => {
      throw new Error('missing');
    });
    const { loader, logError } = input({ readCriteriaFile });

    expect(loader()).toBe('initial criteria');
    expect(logError).toHaveBeenCalledTimes(1);
    expect(readCriteriaFile).toHaveBeenCalledWith('/criteria/triage.md');
  });

  it('accepts text exactly at the byte limit', () => {
    const criteria = 'あ'.repeat(
      Math.floor(INBOUND_TRIAGE_CRITERIA_MAX_BYTES / 3),
    );
    const exactCriteria =
      criteria +
      'x'.repeat(
        INBOUND_TRIAGE_CRITERIA_MAX_BYTES - Buffer.byteLength(criteria, 'utf8'),
      );
    const { loader, logError } = input({
      readCriteriaFile: () => exactCriteria,
    });

    expect(Buffer.byteLength(exactCriteria, 'utf8')).toBe(
      INBOUND_TRIAGE_CRITERIA_MAX_BYTES,
    );
    expect(loader()).toBe(exactCriteria);
    expect(logError).not.toHaveBeenCalled();
  });
});
