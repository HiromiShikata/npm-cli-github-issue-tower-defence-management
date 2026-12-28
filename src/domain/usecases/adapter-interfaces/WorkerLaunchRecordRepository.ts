import {
  WorkerLaunchRecord,
  WorkerLaunchSettlement,
} from '../../entities/WorkerLaunchRecord';

export interface WorkerLaunchRecordRepository {
  listRecords(): Promise<WorkerLaunchRecord[]>;
  createRecord(record: WorkerLaunchRecord): Promise<void>;
  settleRecord(
    launchId: string,
    settlement: WorkerLaunchSettlement,
  ): Promise<void>;
}
