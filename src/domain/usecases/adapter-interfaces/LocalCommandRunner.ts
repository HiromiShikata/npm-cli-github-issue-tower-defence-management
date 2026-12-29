export interface LocalCommandRunnerOptions {
  cwd?: string;
  env?: Record<string, string>;
  unsetEnvNames?: readonly string[];
  timeout?: number;
  killSignal?: NodeJS.Signals;
  killProcessGroup?: boolean;
}

export interface LocalCommandRunner {
  runCommand(
    program: string,
    args: string[],
    options?: LocalCommandRunnerOptions,
  ): Promise<{
    stdout: string;
    stderr: string;
    exitCode: number;
  }>;
  spawnInteractive(program: string, args: string[]): void;
}
