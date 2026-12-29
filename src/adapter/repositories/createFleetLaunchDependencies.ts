import { FleetLaunchDependencies } from '../../domain/usecases/RevertOrphanedPreparationUseCase';
import { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  defaultWorkerLaunchRecordDirectoryPath,
  FileSystemWorkerLaunchRecordRepository,
} from './FileSystemWorkerLaunchRecordRepository';
import { SshWorkerLaunchLivenessRepository } from './SshWorkerLaunchLivenessRepository';

export const createFleetLaunchDependencies = (
  localCommandRunner: LocalCommandRunner,
): FleetLaunchDependencies => ({
  workerLaunchRecordRepository: new FileSystemWorkerLaunchRecordRepository(
    defaultWorkerLaunchRecordDirectoryPath(),
  ),
  workerLaunchLivenessRepository: new SshWorkerLaunchLivenessRepository(
    localCommandRunner,
  ),
});
