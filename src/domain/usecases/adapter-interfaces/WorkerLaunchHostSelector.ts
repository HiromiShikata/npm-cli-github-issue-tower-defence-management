export type WorkerLaunchHostRefusal = {
  host: string;
  reasons: string[];
};

export type WorkerLaunchHostSelection = {
  launchHost: string | null;
  launchHostBootId?: string | null;
  refusals: WorkerLaunchHostRefusal[];
};

export interface WorkerLaunchHostSelector {
  select(params: {
    localOnly: boolean;
    excludedHostNames: string[];
  }): Promise<WorkerLaunchHostSelection>;
}
