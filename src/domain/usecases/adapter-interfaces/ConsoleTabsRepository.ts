import {
  ConsoleListItem,
  ConsoleTabName,
} from '../console/GenerateConsoleListsUseCase';
import { IssueUpdate } from '../../entities/IssueUpdate';

export interface ConsoleTabsRepository {
  listRepositoryNamesWithOwner?(): string[];
  patchIssueUpdates?(updates: IssueUpdate[]): void;
  patchIssueTabTransition(params: {
    projectItemId: string;
    item: ConsoleListItem;
    targetTabName: ConsoleTabName | null;
  }): void;
}
