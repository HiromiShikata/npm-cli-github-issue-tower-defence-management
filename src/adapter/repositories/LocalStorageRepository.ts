import fs from 'fs';
import { randomUUID } from 'crypto';

const isErrorWithCode = (err: unknown, code: string): boolean => {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === code
  );
};

const readFileUtf8 = (path: string): string => {
  return fs.readFileSync(path, 'utf8');
};

export class LocalStorageRepository {
  readAsync = async (path: string): Promise<string> => {
    return fs.promises.readFile(path, 'utf8');
  };
  readOrNullAsync = async (path: string): Promise<string | null> => {
    try {
      return await this.readAsync(path);
    } catch (err) {
      if (isErrorWithCode(err, 'ENOENT')) {
        return null;
      }
      console.warn(
        'LocalStorageRepository.readOrNull: failed to read %s',
        path,
        err,
      );
      return null;
    }
  };
  writeAsync = async (path: string, value: string): Promise<void> => {
    const dirPath = path.split('/').slice(0, -1).join('/');
    await fs.promises.mkdir(dirPath, { recursive: true });
    await fs.promises.writeFile(path, value, 'utf8');
  };
  renameAsync = async (oldPath: string, newPath: string): Promise<void> => {
    await fs.promises.rename(oldPath, newPath);
  };
  listFilesAsync = async (dirPath: string): Promise<string[]> => {
    try {
      return await fs.promises.readdir(dirPath);
    } catch (err) {
      if (isErrorWithCode(err, 'ENOENT')) return [];
      throw err;
    }
  };
  mkdirAsync = async (dirPath: string): Promise<void> => {
    await fs.promises.mkdir(dirPath, { recursive: true });
  };
  removeAsync = async (path: string): Promise<void> => {
    await fs.promises.rm(path, { force: true, recursive: true });
  };
  tryCreateExclusiveAsync = async (
    path: string,
    content?: string,
  ): Promise<boolean> => {
    if (content === undefined) {
      try {
        const fileHandle = await fs.promises.open(path, 'wx');
        await fileHandle.close();
        return true;
      } catch (err) {
        if (isErrorWithCode(err, 'EEXIST')) return false;
        throw err;
      }
    }
    const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(tempPath, content, 'utf8');
      await fs.promises.link(tempPath, path);
      return true;
    } catch (err) {
      if (isErrorWithCode(err, 'EEXIST')) return false;
      throw err;
    } finally {
      await fs.promises.rm(tempPath, { force: true });
    }
  };
  statMtimeMsAsync = async (path: string): Promise<number | null> => {
    try {
      return (await fs.promises.stat(path)).mtimeMs;
    } catch (err) {
      if (isErrorWithCode(err, 'ENOENT')) {
        return null;
      }
      console.warn(
        'LocalStorageRepository.statMtimeMs: failed to stat %s',
        path,
        err,
      );
      return null;
    }
  };
  statFingerprintAsync = async (
    path: string,
  ): Promise<ReturnType<LocalStorageRepository['statFingerprint']>> => {
    try {
      const stat = await fs.promises.stat(path, { bigint: true });
      return {
        inode: Number(stat.ino),
        size: Number(stat.size),
        mtimeNs: stat.mtimeNs,
        ctimeNs: stat.ctimeNs,
      };
    } catch (err) {
      if (isErrorWithCode(err, 'ENOENT')) return null;
      throw err;
    }
  };
  statFingerprint = (
    path: string,
  ): {
    inode: number;
    size: number;
    mtimeNs: bigint;
    ctimeNs: bigint;
  } | null => {
    try {
      const stat = fs.statSync(path, { bigint: true });
      return {
        inode: Number(stat.ino),
        size: Number(stat.size),
        mtimeNs: stat.mtimeNs,
        ctimeNs: stat.ctimeNs,
      };
    } catch (error) {
      if (isErrorWithCode(error, 'ENOENT')) return null;
      throw error;
    }
  };
  write = (path: string, value: string) => {
    const dirPath = path.split('/').slice(0, -1).join('/');
    this.mkdir(dirPath);
    fs.writeFileSync(path, value, 'utf8');
  };
  read = (path: string): string | null => {
    return readFileUtf8(path);
  };
  rename = (oldPath: string, newPath: string) => {
    fs.renameSync(oldPath, newPath);
  };
  listFiles = (dirPath: string): string[] => {
    if (!fs.existsSync(dirPath)) {
      return [];
    }
    return fs.readdirSync(dirPath);
  };
  mkdir = (dirPath: string) => {
    fs.mkdirSync(dirPath, { recursive: true });
  };
  remove = (path: string) => {
    fs.rmSync(path, {
      force: true,
      recursive: true,
    });
  };
  tryCreateExclusive = (path: string, content?: string): boolean => {
    if (content === undefined) {
      try {
        const fileDescriptor = fs.openSync(
          path,
          fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY,
        );
        fs.closeSync(fileDescriptor);
        return true;
      } catch (err) {
        if (isErrorWithCode(err, 'EEXIST')) {
          return false;
        }
        throw err;
      }
    }
    const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tempPath, content, 'utf8');
      fs.linkSync(tempPath, path);
      return true;
    } catch (err) {
      if (isErrorWithCode(err, 'EEXIST')) {
        return false;
      }
      throw err;
    } finally {
      fs.rmSync(tempPath, { force: true });
    }
  };
  isProcessAlive: (pid: number) => boolean = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      if (isErrorWithCode(err, 'EPERM')) return true;
      if (isErrorWithCode(err, 'ESRCH')) return false;
      throw err;
    }
  };
  readProcessStartTime: (pid: number) => string | null = (
    pid: number,
  ): string | null => {
    try {
      const stat = readFileUtf8(`/proc/${pid}/stat`);
      const closingParenthesis = stat.lastIndexOf(')');
      if (closingParenthesis < 0) return null;
      const fields = stat.slice(closingParenthesis + 2).split(' ');
      return fields[19] ?? null;
    } catch {
      return null;
    }
  };
  statMtimeMs = (path: string): number | null => {
    try {
      return fs.statSync(path).mtimeMs;
    } catch (err) {
      if (isErrorWithCode(err, 'ENOENT')) {
        return null;
      }
      console.warn(
        'LocalStorageRepository.statMtimeMs: failed to stat %s',
        path,
        err,
      );
      return null;
    }
  };
  readOrNull = (path: string): string | null => {
    try {
      return readFileUtf8(path);
    } catch (err) {
      if (isErrorWithCode(err, 'ENOENT')) {
        return null;
      }
      console.warn(
        'LocalStorageRepository.readOrNull: failed to read %s',
        path,
        err,
      );
      return null;
    }
  };
}
