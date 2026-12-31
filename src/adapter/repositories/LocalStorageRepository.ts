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
