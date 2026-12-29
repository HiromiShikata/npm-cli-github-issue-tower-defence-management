import fs from 'fs';
import util from 'util';
import { LocalStorageRepository } from './LocalStorageRepository';

type WriteParams = Parameters<LocalStorageRepository['write']>;
type ReadParams = Parameters<LocalStorageRepository['read']>;
type ReadReturn = ReturnType<LocalStorageRepository['read']>;
type ListFilesParams = Parameters<LocalStorageRepository['listFiles']>;
type ListFilesReturn = ReturnType<LocalStorageRepository['listFiles']>;
type MkdirParams = Parameters<LocalStorageRepository['mkdir']>;

const pathsWithFormatSpecifiers: string[] = [
  '/path/%s/file',
  '/path/%d/file',
  '/path/%j/file',
  '/path/%%/file',
  '/path/%o-%O-%i-%f-%c/file',
];

const callAndCaptureRenderedWarnings = <T>(
  action: () => T,
): { result: T; renderedWarnings: string[] } => {
  const mockConsoleWarn = jest.spyOn(console, 'warn').mockImplementation();
  try {
    const result = action();
    const renderedWarnings = mockConsoleWarn.mock.calls.map((args: unknown[]) =>
      util.format(...args),
    );
    return { result, renderedWarnings };
  } finally {
    mockConsoleWarn.mockRestore();
  }
};

describe('LocalStorageRepository', () => {
  let repository: LocalStorageRepository;
  let mockWriteFileSync: jest.SpiedFunction<typeof fs.writeFileSync>;
  let mockReadFileSync: jest.SpyInstance;
  let mockReaddirSync: jest.SpyInstance;
  let mockMkdirSync: jest.SpyInstance;
  let mockExistsSync: jest.SpyInstance;
  let mockRenameSync: jest.SpyInstance;
  let mockOpenSync: jest.SpyInstance;
  let mockCloseSync: jest.SpyInstance;
  let mockStatSync: jest.SpyInstance;

  beforeEach(() => {
    repository = new LocalStorageRepository();
    mockWriteFileSync = jest.spyOn(fs, 'writeFileSync').mockImplementation();
    mockReadFileSync = jest
      .spyOn(fs, 'readFileSync')
      .mockImplementation(() => '');
    mockReaddirSync = jest.spyOn(fs, 'readdirSync').mockImplementation();
    mockMkdirSync = jest.spyOn(fs, 'mkdirSync').mockImplementation();
    mockExistsSync = jest.spyOn(fs, 'existsSync').mockImplementation();
    mockRenameSync = jest.spyOn(fs, 'renameSync').mockImplementation();
    mockOpenSync = jest.spyOn(fs, 'openSync').mockImplementation();
    mockCloseSync = jest.spyOn(fs, 'closeSync').mockImplementation();
    mockStatSync = jest.spyOn(fs, 'statSync').mockImplementation();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('write', () => {
    const testCases: Array<{
      name: string;
      params: WriteParams;
      expected: void;
    }> = [
      {
        name: 'writes content to file',
        params: ['/path/to/file.txt', 'content'],
        expected: undefined,
      },
      {
        name: 'writes empty string to file',
        params: ['/path/to/file.txt', ''],
        expected: undefined,
      },
    ];

    testCases.forEach(({ name, params }) => {
      test(name, () => {
        repository.write(...params);
        expect(mockWriteFileSync).toHaveBeenCalledWith(
          params[0],
          params[1],
          'utf8',
        );
      });
    });
  });

  describe('rename', () => {
    test('renames a file from the old path to the new path', () => {
      repository.rename('/path/to/file.txt.tmp', '/path/to/file.txt');
      expect(mockRenameSync).toHaveBeenCalledWith(
        '/path/to/file.txt.tmp',
        '/path/to/file.txt',
      );
    });
  });

  describe('read', () => {
    const testCases: Array<{
      name: string;
      params: ReadParams;
      mockReturn: string;
      expected: ReadReturn;
    }> = [
      {
        name: 'reads content from file',
        params: ['/path/to/file.txt'],
        mockReturn: 'file content',
        expected: 'file content',
      },
      {
        name: 'reads empty file',
        params: ['/path/to/empty.txt'],
        mockReturn: '',
        expected: '',
      },
    ];

    testCases.forEach(({ name, params, mockReturn, expected }) => {
      test(name, () => {
        mockReadFileSync.mockReturnValue(mockReturn);
        const result = repository.read(...params);
        expect(result).toBe(expected);
        expect(mockReadFileSync).toHaveBeenCalledWith(params[0], 'utf8');
      });
    });

    test('throws the underlying error without catching when the file does not exist (ENOENT)', () => {
      const enoentError = Object.assign(new Error('no such file'), {
        code: 'ENOENT',
      });
      mockReadFileSync.mockImplementation(() => {
        throw enoentError;
      });

      expect(() => repository.read('/path/to/missing.txt')).toThrow(
        enoentError,
      );
      expect(mockReadFileSync).toHaveBeenCalledWith(
        '/path/to/missing.txt',
        'utf8',
      );
    });
  });

  describe('listFiles', () => {
    const testCases: Array<{
      name: string;
      params: ListFilesParams;
      existsSyncReturn: boolean;
      readdirSyncReturn: string[];
      expected: ListFilesReturn;
    }> = [
      {
        name: 'lists files in existing directory',
        params: ['/path/to/dir'],
        existsSyncReturn: true,
        readdirSyncReturn: ['file1.txt', 'file2.txt'],
        expected: ['file1.txt', 'file2.txt'],
      },
      {
        name: 'returns empty array for non-existing directory',
        params: ['/path/to/nonexistent'],
        existsSyncReturn: false,
        readdirSyncReturn: [],
        expected: [],
      },
    ];

    testCases.forEach(
      ({ name, params, existsSyncReturn, readdirSyncReturn, expected }) => {
        test(name, () => {
          mockExistsSync.mockReturnValue(existsSyncReturn);
          mockReaddirSync.mockReturnValue(readdirSyncReturn);
          const result = repository.listFiles(...params);
          expect(result).toEqual(expected);
          if (existsSyncReturn) {
            expect(mockReaddirSync).toHaveBeenCalledWith(params[0]);
          } else {
            expect(mockReaddirSync).not.toHaveBeenCalled();
          }
        });
      },
    );
  });

  describe('mkdir', () => {
    const testCases: Array<{
      name: string;
      params: MkdirParams;
      expected: void;
    }> = [
      {
        name: 'creates directory with recursive option',
        params: ['/path/to/new/dir'],
        expected: undefined,
      },
      {
        name: 'creates nested directories',
        params: ['/deeply/nested/directory/path'],
        expected: undefined,
      },
    ];

    testCases.forEach(({ name, params }) => {
      test(name, () => {
        repository.mkdir(...params);
        expect(mockMkdirSync).toHaveBeenCalledWith(params[0], {
          recursive: true,
        });
      });
    });
  });

  describe('tryCreateExclusive', () => {
    test('opens the path exclusively, closes the descriptor, and returns true when creation succeeds', () => {
      mockOpenSync.mockReturnValue(7);

      const result = repository.tryCreateExclusive('/path/to/.write.lock');

      expect(result).toBe(true);
      expect(mockOpenSync).toHaveBeenCalledWith(
        '/path/to/.write.lock',
        fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
      );
      expect(mockCloseSync).toHaveBeenCalledWith(7);
    });

    test('returns false without throwing when the path already exists (EEXIST)', () => {
      const eexistError = Object.assign(new Error('file already exists'), {
        code: 'EEXIST',
      });
      mockOpenSync.mockImplementation(() => {
        throw eexistError;
      });

      const result = repository.tryCreateExclusive('/path/to/.write.lock');

      expect(result).toBe(false);
      expect(mockCloseSync).not.toHaveBeenCalled();
    });

    test('rethrows an error whose code is not EEXIST', () => {
      const permissionError = Object.assign(new Error('permission denied'), {
        code: 'EACCES',
      });
      mockOpenSync.mockImplementation(() => {
        throw permissionError;
      });

      expect(() =>
        repository.tryCreateExclusive('/path/to/.write.lock'),
      ).toThrow(permissionError);
    });
  });

  describe('new process and hard-link primitives', () => {
    test('writes content to a temporary file, links it, and removes the temporary file', () => {
      const mockLinkSync = jest.spyOn(fs, 'linkSync').mockImplementation();
      const mockRmSync = jest.spyOn(fs, 'rmSync').mockImplementation();

      const result = repository.tryCreateExclusive('/tmp/target', 'content');
      const tempPath = mockWriteFileSync.mock.calls[0]?.[0];

      expect(result).toBe(true);
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        tempPath,
        'content',
        'utf8',
      );
      expect(mockLinkSync).toHaveBeenCalledWith(tempPath, '/tmp/target');
      expect(mockRmSync).toHaveBeenCalledWith(tempPath, { force: true });
    });

    test('returns false on EEXIST from linkSync and removes the temporary file', () => {
      const eexistError = Object.assign(new Error('file already exists'), {
        code: 'EEXIST',
      });
      const mockLinkSync = jest.spyOn(fs, 'linkSync').mockImplementation(() => {
        throw eexistError;
      });
      const mockRmSync = jest.spyOn(fs, 'rmSync').mockImplementation();

      const result = repository.tryCreateExclusive('/tmp/target', 'content');
      const tempPath = mockWriteFileSync.mock.calls[0]?.[0];

      expect(result).toBe(false);
      expect(mockLinkSync).toHaveBeenCalledWith(tempPath, '/tmp/target');
      expect(mockRmSync).toHaveBeenCalledWith(tempPath, { force: true });
    });

    test('rethrows other linkSync errors and removes the temporary file', () => {
      const permissionError = Object.assign(new Error('permission denied'), {
        code: 'EACCES',
      });
      const mockLinkSync = jest.spyOn(fs, 'linkSync').mockImplementation(() => {
        throw permissionError;
      });
      const mockRmSync = jest.spyOn(fs, 'rmSync').mockImplementation();

      expect(() =>
        repository.tryCreateExclusive('/tmp/target', 'content'),
      ).toThrow(permissionError);
      const tempPath = mockWriteFileSync.mock.calls[0]?.[0];
      expect(mockLinkSync).toHaveBeenCalledWith(tempPath, '/tmp/target');
      expect(mockRmSync).toHaveBeenCalledWith(tempPath, { force: true });
    });

    test.each([
      { name: 'returns true for EPERM', code: 'EPERM', expected: true },
      { name: 'returns false for ESRCH', code: 'ESRCH', expected: false },
    ])('$name when process.kill reports the error', ({ code, expected }) => {
      const processKill = jest.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error(code), { code });
      });

      const result = repository.isProcessAlive(4242);

      expect(result).toBe(expected);
      expect(processKill).toHaveBeenCalledWith(4242, 0);
    });

    test('rethrows an unexpected process liveness error', () => {
      const error = Object.assign(new Error('unexpected'), { code: 'EIO' });
      jest.spyOn(process, 'kill').mockImplementation(() => {
        throw error;
      });

      expect(() => repository.isProcessAlive(4242)).toThrow(error);
    });

    test('reads Linux process starttime field 22 from proc stat', () => {
      mockReadFileSync.mockReturnValue(
        '4242 (node process) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 424242 23',
      );

      const result = repository.readProcessStartTime(4242);

      expect(result).toBe('424242');
      expect(mockReadFileSync).toHaveBeenCalledWith('/proc/4242/stat', 'utf8');
    });

    test('returns null when proc stat cannot be read', () => {
      mockReadFileSync.mockImplementation(() => {
        throw Object.assign(new Error('missing process'), { code: 'ENOENT' });
      });

      const result = repository.readProcessStartTime(4242);

      expect(result).toBeNull();
    });
  });

  describe('statMtimeMs', () => {
    test('returns the last-modified time in milliseconds for an existing path', () => {
      mockStatSync.mockReturnValue({ mtimeMs: 1735689600000 });

      const result = repository.statMtimeMs('/path/to/.write.lock');

      expect(result).toBe(1735689600000);
      expect(mockStatSync).toHaveBeenCalledWith('/path/to/.write.lock');
    });

    test('returns null when the path does not exist', () => {
      const enoentError = Object.assign(new Error('no such file'), {
        code: 'ENOENT',
      });
      mockStatSync.mockImplementation(() => {
        throw enoentError;
      });

      const result = repository.statMtimeMs('/path/to/missing.lock');

      expect(result).toBeNull();
    });

    test('returns null when any other stat error occurs', () => {
      mockStatSync.mockImplementation(() => {
        throw new Error('unexpected stat failure');
      });

      const result = repository.statMtimeMs('/path/to/.write.lock');

      expect(result).toBeNull();
    });

    test('logs a warning when any other stat error occurs', () => {
      const mockConsoleWarn = jest.spyOn(console, 'warn').mockImplementation();
      const unexpectedError = Object.assign(new Error('permission denied'), {
        code: 'EACCES',
      });
      mockStatSync.mockImplementation(() => {
        throw unexpectedError;
      });

      repository.statMtimeMs('/path/to/.write.lock');

      expect(mockConsoleWarn).toHaveBeenCalled();

      mockConsoleWarn.mockRestore();
    });

    test('renders one warning line with the plain path and the error message when any other stat error occurs', () => {
      const errorMessage = 'permission denied while statting the path';
      mockStatSync.mockImplementation(() => {
        throw Object.assign(new Error(errorMessage), { code: 'EACCES' });
      });
      const path = '/path/to/file.txt';
      const expectedLinePrefix = `LocalStorageRepository.statMtimeMs: failed to stat ${path}`;

      const { result, renderedWarnings } = callAndCaptureRenderedWarnings(() =>
        repository.statMtimeMs(path),
      );

      expect({
        result,
        renderedWarningCount: renderedWarnings.length,
        renderedLinePrefix: (renderedWarnings[0] ?? '').slice(
          0,
          expectedLinePrefix.length,
        ),
        renderedLineContainsErrorMessage: (renderedWarnings[0] ?? '').includes(
          errorMessage,
        ),
      }).toEqual({
        result: null,
        renderedWarningCount: 1,
        renderedLinePrefix: expectedLinePrefix,
        renderedLineContainsErrorMessage: true,
      });
    });

    test('does not log a warning when the stat succeeds', () => {
      mockStatSync.mockReturnValue({ mtimeMs: 1735689600000 });

      const { result, renderedWarnings } = callAndCaptureRenderedWarnings(() =>
        repository.statMtimeMs('/path/to/.write.lock'),
      );

      expect({ result, renderedWarnings }).toEqual({
        result: 1735689600000,
        renderedWarnings: [],
      });
    });

    test('renders a path containing format specifiers literally and keeps the error message in the warning line when any other stat error occurs', () => {
      const errorMessage = 'permission denied while statting the path';
      mockStatSync.mockImplementation(() => {
        throw Object.assign(new Error(errorMessage), { code: 'EACCES' });
      });

      const observations = pathsWithFormatSpecifiers.map((path) => {
        const expectedLinePrefix = `LocalStorageRepository.statMtimeMs: failed to stat ${path}`;
        const { result, renderedWarnings } = callAndCaptureRenderedWarnings(
          () => repository.statMtimeMs(path),
        );
        return {
          path,
          result,
          renderedWarningCount: renderedWarnings.length,
          renderedLinePrefix: (renderedWarnings[0] ?? '').slice(
            0,
            expectedLinePrefix.length,
          ),
          renderedLineContainsErrorMessage: (
            renderedWarnings[0] ?? ''
          ).includes(errorMessage),
        };
      });

      expect(observations).toEqual(
        pathsWithFormatSpecifiers.map((path) => ({
          path,
          result: null,
          renderedWarningCount: 1,
          renderedLinePrefix: `LocalStorageRepository.statMtimeMs: failed to stat ${path}`,
          renderedLineContainsErrorMessage: true,
        })),
      );
    });

    test('does not log a warning when the path does not exist (ENOENT)', () => {
      const mockConsoleWarn = jest.spyOn(console, 'warn').mockImplementation();
      const enoentError = Object.assign(new Error('no such file'), {
        code: 'ENOENT',
      });
      mockStatSync.mockImplementation(() => {
        throw enoentError;
      });

      repository.statMtimeMs('/path/to/missing.lock');

      expect(mockConsoleWarn).not.toHaveBeenCalled();

      mockConsoleWarn.mockRestore();
    });
  });

  describe('readOrNull', () => {
    test('returns the file content as utf8 text when the file exists', () => {
      mockReadFileSync.mockReturnValue('file content');

      const result = repository.readOrNull('/path/to/file.txt');

      expect(result).toBe('file content');
      expect(mockReadFileSync).toHaveBeenCalledWith(
        '/path/to/file.txt',
        'utf8',
      );
    });

    test('returns null without throwing when the file does not exist (ENOENT)', () => {
      const enoentError = Object.assign(new Error('no such file'), {
        code: 'ENOENT',
      });
      mockReadFileSync.mockImplementation(() => {
        throw enoentError;
      });

      const result = repository.readOrNull('/path/to/missing.txt');

      expect(result).toBeNull();
    });

    test('does not log a warning when the file does not exist (ENOENT)', () => {
      const mockConsoleWarn = jest.spyOn(console, 'warn').mockImplementation();
      const enoentError = Object.assign(new Error('no such file'), {
        code: 'ENOENT',
      });
      mockReadFileSync.mockImplementation(() => {
        throw enoentError;
      });

      repository.readOrNull('/path/to/missing.txt');

      expect(mockConsoleWarn).not.toHaveBeenCalled();

      mockConsoleWarn.mockRestore();
    });

    test('returns null without throwing when any other read error occurs', () => {
      const permissionError = Object.assign(new Error('permission denied'), {
        code: 'EACCES',
      });
      mockReadFileSync.mockImplementation(() => {
        throw permissionError;
      });

      const result = repository.readOrNull('/path/to/file.txt');

      expect(result).toBeNull();
    });

    test('logs a warning when any other read error occurs', () => {
      const mockConsoleWarn = jest.spyOn(console, 'warn').mockImplementation();
      const permissionError = Object.assign(new Error('permission denied'), {
        code: 'EACCES',
      });
      mockReadFileSync.mockImplementation(() => {
        throw permissionError;
      });

      repository.readOrNull('/path/to/file.txt');

      expect(mockConsoleWarn).toHaveBeenCalled();

      mockConsoleWarn.mockRestore();
    });

    test('renders one warning line with the plain path and the error message when any other read error occurs', () => {
      const errorMessage = 'permission denied while reading the path';
      mockReadFileSync.mockImplementation(() => {
        throw Object.assign(new Error(errorMessage), { code: 'EACCES' });
      });
      const path = '/path/to/file.txt';
      const expectedLinePrefix = `LocalStorageRepository.readOrNull: failed to read ${path}`;

      const { result, renderedWarnings } = callAndCaptureRenderedWarnings(() =>
        repository.readOrNull(path),
      );

      expect({
        result,
        renderedWarningCount: renderedWarnings.length,
        renderedLinePrefix: (renderedWarnings[0] ?? '').slice(
          0,
          expectedLinePrefix.length,
        ),
        renderedLineContainsErrorMessage: (renderedWarnings[0] ?? '').includes(
          errorMessage,
        ),
      }).toEqual({
        result: null,
        renderedWarningCount: 1,
        renderedLinePrefix: expectedLinePrefix,
        renderedLineContainsErrorMessage: true,
      });
    });

    test('does not log a warning when the read succeeds', () => {
      mockReadFileSync.mockReturnValue('file content');

      const { result, renderedWarnings } = callAndCaptureRenderedWarnings(() =>
        repository.readOrNull('/path/to/file.txt'),
      );

      expect({ result, renderedWarnings }).toEqual({
        result: 'file content',
        renderedWarnings: [],
      });
    });

    test('renders a path containing format specifiers literally and keeps the error message in the warning line when any other read error occurs', () => {
      const errorMessage = 'permission denied while reading the path';
      mockReadFileSync.mockImplementation(() => {
        throw Object.assign(new Error(errorMessage), { code: 'EACCES' });
      });

      const observations = pathsWithFormatSpecifiers.map((path) => {
        const expectedLinePrefix = `LocalStorageRepository.readOrNull: failed to read ${path}`;
        const { result, renderedWarnings } = callAndCaptureRenderedWarnings(
          () => repository.readOrNull(path),
        );
        return {
          path,
          result,
          renderedWarningCount: renderedWarnings.length,
          renderedLinePrefix: (renderedWarnings[0] ?? '').slice(
            0,
            expectedLinePrefix.length,
          ),
          renderedLineContainsErrorMessage: (
            renderedWarnings[0] ?? ''
          ).includes(errorMessage),
        };
      });

      expect(observations).toEqual(
        pathsWithFormatSpecifiers.map((path) => ({
          path,
          result: null,
          renderedWarningCount: 1,
          renderedLinePrefix: `LocalStorageRepository.readOrNull: failed to read ${path}`,
          renderedLineContainsErrorMessage: true,
        })),
      );
    });
  });
});
