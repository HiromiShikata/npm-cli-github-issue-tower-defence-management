import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type SshHost = {
  name: string;
  address: string;
  port: number;
  user: string;
};

export type SshInvocation = { file: string; args: string[] };

type SshCommandRunner = (
  invocation: SshInvocation,
  timeoutMs: number,
  reportWarning?: (stderr: string) => void,
) => Promise<string>;

type BuildSshInvocation = (
  host: SshHost,
  command: string,
  controlSocketPath?: string | null,
) => SshInvocation;

export type SshCommandResult = {
  output: string;
  controlSocketPath: string | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class SshControlSocket {
  private readonly reportReuseUnavailable: (reason: string) => void;

  private reuseUnavailable = false;

  private reusableDirectory: string | null;

  public constructor(
    private readonly directory: string,
    private readonly runRemoteCommand: SshCommandRunner,
    private readonly buildSshInvocation: BuildSshInvocation,
    private readonly reportError: (message: string) => void,
  ) {
    this.reusableDirectory = directory;
    this.reportReuseUnavailable = (reason) => {
      if (this.reuseUnavailable) return;
      this.reuseUnavailable = true;
      this.reusableDirectory = null;
      this.reportError(`ssh connection reuse is unavailable: ${reason}`);
    };
    this.prepareDirectory();
  }

  public controlSocketPathForHost(host: SshHost): string | null {
    if (this.reusableDirectory === null) return null;
    const controlSocketPath = path.join(
      this.reusableDirectory,
      crypto
        .createHash('sha256')
        .update(`${host.user}@${host.address}:${host.port}`)
        .digest('hex')
        .slice(0, 16),
    );
    if (Buffer.byteLength(controlSocketPath) > 90) {
      this.reportReuseUnavailable(
        'control socket path is longer than 90 bytes',
      );
      return null;
    }
    try {
      const socketStat = fs.lstatSync(controlSocketPath);
      if (!socketStat.isSocket()) {
        this.reportReuseUnavailable(
          'an entry already exists at the control socket path',
        );
        return null;
      }
    } catch (error) {
      if (!(isRecord(error) && error.code === 'ENOENT')) {
        this.reportReuseUnavailable(errorMessage(error));
        return null;
      }
    }
    return controlSocketPath;
  }

  public async run(
    host: SshHost,
    command: string,
    timeoutMs: number,
    controlSocketPath: string | null,
  ): Promise<SshCommandResult> {
    let reuseWarning = false;
    const reportWarning =
      controlSocketPath === null
        ? undefined
        : (stderr: string): void => {
            if (!/master hello exchange failed|mux_client/.test(stderr)) return;
            reuseWarning = true;
            this.reportReuseUnavailable(stderr);
            this.unlinkSocket(controlSocketPath);
          };
    try {
      return {
        output: await this.runRemoteCommand(
          this.buildSshInvocation(host, command, controlSocketPath),
          timeoutMs,
          reportWarning,
        ),
        controlSocketPath: reuseWarning ? null : controlSocketPath,
      };
    } catch (error) {
      if (controlSocketPath === null) throw error;
      const message = errorMessage(error);
      if (/unix_listener|too long for Unix domain socket/.test(message)) {
        this.reportReuseUnavailable(message);
        return {
          output: await this.runRemoteCommand(
            this.buildSshInvocation(host, command),
            timeoutMs,
          ),
          controlSocketPath: null,
        };
      }
      await this.checkAndUnlinkFailedSocket(host, controlSocketPath);
      throw error;
    }
  }

  private prepareDirectory(): void {
    try {
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      const directoryStat = fs.lstatSync(this.directory);
      if (!directoryStat.isDirectory())
        throw new Error('control socket path is not a real directory');
      const uid = process.getuid?.();
      if (uid === undefined || directoryStat.uid !== uid)
        throw new Error('control socket directory is owned by another user');
      if ((directoryStat.mode & 0o077) !== 0)
        fs.chmodSync(this.directory, 0o700);
    } catch (error) {
      this.reportReuseUnavailable(errorMessage(error));
    }
  }

  private async checkAndUnlinkFailedSocket(
    host: SshHost,
    controlSocketPath: string,
  ): Promise<void> {
    try {
      const socketStat = fs.lstatSync(controlSocketPath);
      if (!socketStat.isSocket()) return;
      try {
        await this.runRemoteCommand(
          {
            file: 'ssh',
            args: [
              '-o',
              `ControlPath=${controlSocketPath}`,
              '-O',
              'check',
              '-p',
              String(host.port),
              `${host.user}@${host.address}`,
            ],
          },
          2000,
        );
      } catch (error) {
        this.reportError(
          `ssh control socket check failed for ${host.name}: ${errorMessage(error)}`,
        );
        this.unlinkSocket(controlSocketPath);
      }
    } catch (error) {
      if (!(isRecord(error) && error.code === 'ENOENT')) {
        this.reportError(
          `could not inspect SSH control socket ${controlSocketPath}: ${errorMessage(error)}`,
        );
      }
    }
  }

  private unlinkSocket(controlSocketPath: string): void {
    try {
      fs.unlinkSync(controlSocketPath);
    } catch (error) {
      if (!(isRecord(error) && error.code === 'ENOENT')) {
        this.reportError(
          `could not remove SSH control socket ${controlSocketPath}: ${errorMessage(error)}`,
        );
      }
    }
  }
}
