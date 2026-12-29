import { Issue } from '../entities/Issue';
import { Project } from '../entities/Project';
import { IssueCommentRepository } from './adapter-interfaces/IssueCommentRepository';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import { IssueAgentCommentWakeUseCase } from './IssueAgentCommentWakeUseCase';

export class RecentlyUpdatedAgentCommentWakeUseCase {
  constructor(
    readonly dependencies: {
      listRecentlyCommentedIssueUrls: (sinceIso: string) => Promise<string[]>;
      projectOf: () => Promise<Project>;
      allowedIssueAuthors: string[] | null;
      issueRepository: Pick<
        IssueRepository,
        | 'get'
        | 'getIssueByUrl'
        | 'updateStatus'
        | 'clearProjectField'
        | 'removeIssueFromProjectCache'
      >;
      issueCommentRepository: Pick<
        IssueCommentRepository,
        'getCommentsFromIssue' | 'createComment'
      >;
    },
  ) {}

  run = async (sinceIso: string): Promise<void> => {
    const { issueRepository, issueCommentRepository } = this.dependencies;
    const urls =
      await this.dependencies.listRecentlyCommentedIssueUrls(sinceIso);
    if (urls.length === 0) return;
    const issues: Issue[] = [];
    for (const url of urls) {
      const issue = await issueRepository.getIssueByUrl(url, {
        bypassCache: true,
      });
      if (issue !== null) issues.push(issue);
    }
    if (issues.length === 0) return;
    await new IssueAgentCommentWakeUseCase({
      issueRepository,
      issueCommentRepository,
    }).run({
      project: await this.dependencies.projectOf(),
      issues,
      allowedIssueAuthors: this.dependencies.allowedIssueAuthors,
    });
  };
}
