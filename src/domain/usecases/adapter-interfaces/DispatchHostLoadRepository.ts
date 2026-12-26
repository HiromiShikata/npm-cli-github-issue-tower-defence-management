export type DispatchHostLoadReading = {
  hostName: string;
  load1: number;
  cpuCount: number;
};

export interface DispatchHostLoadRepository {
  getDispatchHostLoads(params: {
    localOnly: boolean;
  }): Promise<DispatchHostLoadReading[]>;
}
