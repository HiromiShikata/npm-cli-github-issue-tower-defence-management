import type { ConsoleOperationKindApplierFactory } from './githubConsoleOperationApplierContext';
import { createGitHubConsoleIssueOperationKindApplier } from './githubConsoleIssueOperationKindApplier';

export const githubConsoleOperationKindApplierFactories: readonly ConsoleOperationKindApplierFactory[] =
  [createGitHubConsoleIssueOperationKindApplier];
