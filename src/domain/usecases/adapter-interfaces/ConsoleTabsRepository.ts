import {
  ConsoleListItem,
  ConsoleTabName,
} from '../console/GenerateConsoleListsUseCase';
import { IssueUpdate } from '../../entities/IssueUpdate';

export interface ConsoleTabsRepository {
  listRepositoryNamesWithOwner(): string[];
  patchIssueUpdates(updates: IssueUpdate[]): boolean;
  readIssueUpdateWatermark?(repositoryNameWithOwner: string): Date | null;
  writeIssueUpdateWatermark?(
    repositoryNameWithOwner: string,
    watermark: Date,
  ): void;
  writeIssueUpdateWatermarks?(watermarks: ReadonlyMap<string, Date>): void;
  patchIssueTabTransition(params: {
    projectItemId: string;
    item: ConsoleListItem;
    targetTabName: ConsoleTabName | null;
  }): void;
}
