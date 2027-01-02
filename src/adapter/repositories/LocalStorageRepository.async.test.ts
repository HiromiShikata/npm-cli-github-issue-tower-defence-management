import fs from 'fs';
import os from 'os';
import path from 'path';
import { LocalStorageRepository } from './LocalStorageRepository';

describe('LocalStorageRepository asynchronous operations', () => {
  let repository: LocalStorageRepository;
  let temporaryDirectory: string;

  beforeEach(() => {
    repository = new LocalStorageRepository();
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'local-storage-'));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(temporaryDirectory, { force: true, recursive: true });
  });

  test('reads, writes, lists, creates exclusively, stats, and removes asynchronously', async () => {
    const nestedPath = path.join(temporaryDirectory, 'nested', 'value.txt');
    await repository.writeAsync(nestedPath, 'value');

    await expect(repository.readAsync(nestedPath)).resolves.toBe('value');
    await expect(repository.readOrNullAsync(path.join(temporaryDirectory, 'missing'))).resolves.toBeNull();
    await expect(repository.listFilesAsync(path.join(temporaryDirectory, 'missing-dir'))).resolves.toEqual([]);
    await expect(repository.listFilesAsync(path.dirname(nestedPath))).resolves.toEqual(['value.txt']);

    const exclusivePath = path.join(temporaryDirectory, 'exclusive');
    await expect(repository.tryCreateExclusiveAsync(exclusivePath)).resolves.toBe(true);
    await expect(repository.tryCreateExclusiveAsync(exclusivePath)).resolves.toBe(false);
    const contentPath = path.join(temporaryDirectory, 'content-exclusive');
    await expect(repository.tryCreateExclusiveAsync(contentPath, 'content')).resolves.toBe(true);
    await expect(repository.readAsync(contentPath)).resolves.toBe('content');

    await expect(repository.statMtimeMsAsync(path.join(temporaryDirectory, 'missing-stat'))).resolves.toBeNull();
    await expect(repository.statFingerprintAsync(nestedPath)).resolves.toBeDefined();
    await expect(repository.renameAsync(nestedPath, path.join(temporaryDirectory, 'renamed.txt'))).resolves.toBeUndefined();
    await repository.removeAsync(temporaryDirectory);
    expect(fs.existsSync(temporaryDirectory)).toBe(false);
  });

  test('readAsync rejects with the underlying filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'readFile').mockRejectedValue(error);

    await expect(repository.readAsync('/unreadable')).rejects.toBe(error);
  });

  test('readOrNullAsync warns and returns null for a non-missing filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'readFile').mockRejectedValue(error);
    const warning = jest.spyOn(console, 'warn').mockImplementation();

    await expect(repository.readOrNullAsync('/unreadable')).resolves.toBeNull();
    expect(warning).toHaveBeenCalled();
  });

  test('writeAsync rejects when the filesystem cannot create the parent directory', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'mkdir').mockRejectedValue(error);

    await expect(repository.writeAsync('/unwritable/file', 'value')).rejects.toBe(error);
  });

  test('renameAsync rejects with the underlying filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'rename').mockRejectedValue(error);

    await expect(repository.renameAsync('/old', '/new')).rejects.toBe(error);
  });

  test('listFilesAsync rejects with the underlying filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'readdir').mockRejectedValue(error);

    await expect(repository.listFilesAsync('/unreadable')).rejects.toBe(error);
  });

  test('mkdirAsync rejects with the underlying filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'mkdir').mockRejectedValue(error);

    await expect(repository.mkdirAsync('/unwritable')).rejects.toBe(error);
  });

  test('removeAsync rejects with the underlying filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'rm').mockRejectedValue(error);

    await expect(repository.removeAsync('/unremovable')).rejects.toBe(error);
  });

  test('tryCreateExclusiveAsync rejects with the underlying filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'open').mockRejectedValue(error);

    await expect(repository.tryCreateExclusiveAsync('/unwritable')).rejects.toBe(error);
  });

  test('statMtimeMsAsync warns and returns null for a non-missing filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'stat').mockRejectedValue(error);
    const warning = jest.spyOn(console, 'warn').mockImplementation();

    await expect(repository.statMtimeMsAsync('/unreadable')).resolves.toBeNull();
    expect(warning).toHaveBeenCalled();
  });

  test('statFingerprintAsync rejects with the underlying filesystem error', async () => {
    const error = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    jest.spyOn(fs.promises, 'stat').mockRejectedValue(error);

    await expect(repository.statFingerprintAsync('/unreadable')).rejects.toBe(error);
  });
});
