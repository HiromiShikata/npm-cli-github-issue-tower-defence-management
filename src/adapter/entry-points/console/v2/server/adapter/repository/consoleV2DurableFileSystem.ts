import path from 'node:path';

export type ConsoleV2DurableFileSystem = {
  ensureDirectory: (directoryPath: string) => Promise<unknown>;
  readTextIfExists: (filePath: string) => Promise<string | undefined>;
  writeText: (filePath: string, text: string) => Promise<unknown>;
  syncFile: (filePath: string) => Promise<unknown>;
  renameFile: (fromPath: string, toPath: string) => Promise<unknown>;
  syncDirectory: (directoryPath: string) => Promise<unknown>;
};

export const durableWriteText = async (
  fileSystem: ConsoleV2DurableFileSystem,
  filePath: string,
  text: string,
): Promise<void> => {
  const directoryPath = path.dirname(filePath);
  const temporaryFilePath = `${filePath}.tmp`;
  await fileSystem.ensureDirectory(directoryPath);
  await fileSystem.writeText(temporaryFilePath, text);
  await fileSystem.syncFile(temporaryFilePath);
  await fileSystem.renameFile(temporaryFilePath, filePath);
  await fileSystem.syncDirectory(directoryPath);
};
