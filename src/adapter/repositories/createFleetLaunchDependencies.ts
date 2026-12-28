import { FleetLaunchDependencies } from '../../domain/usecases/RevertOrphanedPreparationUseCase';
import { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';
import {
  defaultWorkerLaunchRecordDirectoryPath,
  FileSystemWorkerLaunchRecordRepository,
} from './FileSystemWorkerLaunchRecordRepository';
import { SshWorkerHostStateRepository } from './SshWorkerHostStateRepository';

export const createFleetLaunchDependencies = (
  localCommandRunner: LocalCommandRunner,
): FleetLaunchDependencies => ({
  workerLaunchRecordRepository: new FileSystemWorkerLaunchRecordRepository(
    defaultWorkerLaunchRecordDirectoryPath(),
  ),
  workerHostStateRepository: new SshWorkerHostStateRepository(
    localCommandRunner,
  ),
});
