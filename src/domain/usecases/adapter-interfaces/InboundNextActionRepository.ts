export interface InboundNextActionRepository {
  clearNextActionIfSet(issueUrl: string): Promise<boolean>;
}
