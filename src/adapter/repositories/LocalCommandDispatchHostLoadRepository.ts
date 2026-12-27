import type { DispatchHostLoadRepository } from '../../domain/usecases/adapter-interfaces/DispatchHostLoadRepository';
import type { DispatchHostLoadReading } from '../../domain/usecases/adapter-interfaces/DispatchHostLoadRepository';
import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

export class LocalCommandDispatchHostLoadRepository implements DispatchHostLoadRepository {
  constructor(private readonly localCommandRunner: LocalCommandRunner) {}

  async getDispatchHostLoads(params: {
    localOnly: boolean;
  }): Promise<DispatchHostLoadReading[]> {
    const result = await this.localCommandRunner.runCommand(
      'aw',
      ['--print-dispatch-host-load'],
      {
        env: params.localOnly ? { AW_RUN_LOCAL_ONLY: '1' } : {},
        timeout: 60000,
      },
    );
    if (result.exitCode !== 0) {
      throw new Error(`exit code ${result.exitCode}: ${result.stderr.trim()}`);
    }
    const readings = result.stdout
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length === 3)
      .map(([hostName, load1, cpuCount]) => ({
        hostName,
        load1: Number(load1),
        cpuCount: Number(cpuCount),
      }))
      .filter(
        ({ load1, cpuCount }) =>
          Number.isFinite(load1) &&
          load1 >= 0 &&
          Number.isInteger(cpuCount) &&
          cpuCount > 0,
      );
    if (readings.length === 0) {
      throw new Error(`no parsable host load line: ${result.stdout.trim()}`);
    }
    return readings;
  }
}
