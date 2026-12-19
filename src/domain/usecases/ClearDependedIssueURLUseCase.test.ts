import { mock, MockProxy } from 'jest-mock-extended';
import { IssueRepository } from './adapter-interfaces/IssueRepository';
import {
  ClearDependedIssueURLUseCase,
  GitHubConfirmedNotFoundError,
} from './ClearDependedIssueURLUseCase';
import { Project } from '../entities/Project';
import { Issue } from '../entities/Issue';
import { ICEBOX_STATUS_NAME } from '../entities/WorkflowStatus';
import { StaleProjectItemError } from './SetupTowerDefenceProjectUseCase';

describe('ClearDependedIssueURLUseCase', () => {
  jest.setTimeout(30 * 1000);
  const mockIssueRepository = mock<IssueRepository>();
  describe('run', () => {
    const basicProject = {
      ...mock<Project>(),
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL Separated By Comma',
        fieldId: 'fieldId',
      },
    };
    const basicIssueOne = {
      ...mock<Issue>(),
      url: 'url1',
      dependedIssueUrls: [],
      isClosed: true,
    };
    const basicIssueTwo = {
      ...mock<Issue>(),
      url: 'url2',
      dependedIssueUrls: ['url1'],
      isClosed: false,
    };
    const basicIssueThree = {
      ...mock<Issue>(),
      url: 'url3',
      dependedIssueUrls: ['url1', 'url2'],
      isClosed: false,
    };
    const testCases: {
      name: string;
      input: {
        project: Project;
        issues: Issue[];
        cacheUsed: boolean;
        allowedExternalRepoNameWithOwner?: string | null;
      };
      expectedIssueRepositoryClearProjectFieldCalls: [Project, string, Issue][];
      expectedIssueRepositoryUpdateTextFieldCalls: [
        Project,
        string,
        Issue,
        string,
      ][];
      expectedIssueRepositoryCreateCommentCalls: [Issue, string][];
    }[] = [
      {
        name: 'should not call clearProjectField and createComment when dependedIssueUrlSeparatedByComma is not set',
        input: {
          project: {
            ...basicProject,
            dependedIssueUrlSeparatedByComma: null,
          },
          issues: [basicIssueOne, basicIssueTwo, basicIssueThree],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [],
      },
      {
        name: 'should not call clearProjectField and createComment when dependedIssueUrls is empty',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: [],
            },
            {
              ...basicIssueThree,
              dependedIssueUrls: [],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [],
      },
      {
        name: 'should call clearProjectField and createComment with dependency removed message when dependedIssue is not found',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url4'],
            },
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url5', 'url6'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url4'],
            },
          ],
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url5', 'url6'],
            },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url4'] },
            'Dependency removed:\n- url4',
          ],
          [
            { ...basicIssueThree, dependedIssueUrls: ['url5', 'url6'] },
            'Dependency removed:\n- url5\n- url6',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and two createComment calls when some deps are closed and some are removed',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url1', 'url4'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url1', 'url4'],
            },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            { ...basicIssueThree, dependedIssueUrls: ['url1', 'url4'] },
            'Some depended issues are already closed, removed from dependency field:\n- url1',
          ],
          [
            { ...basicIssueThree, dependedIssueUrls: ['url1', 'url4'] },
            'Dependency removed:\n- url4',
          ],
        ],
      },
      {
        name: 'should not call clearProjectField and createComment when dependedIssue is not closed',
        input: {
          project: basicProject,
          issues: [
            {
              ...basicIssueOne,
              isClosed: false,
            },
            basicIssueTwo,
            basicIssueThree,
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [],
      },
      {
        name: 'should call clearProjectField and createComment when dependedIssue is closed',
        input: {
          project: basicProject,
          issues: [basicIssueOne, basicIssueTwo, basicIssueThree],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [basicProject, 'fieldId', basicIssueTwo],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [
          [basicProject, 'fieldId', basicIssueThree, 'url2'],
        ],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            basicIssueTwo,
            'All depended issues are already closed, dependency field cleared:\n- url1',
          ],
          [
            basicIssueThree,
            'Some depended issues are already closed, removed from dependency field:\n- url1',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and createComment once for one closed dependedIssue',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            basicIssueTwo,
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url2'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [basicProject, 'fieldId', basicIssueTwo],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            basicIssueTwo,
            'All depended issues are already closed, dependency field cleared:\n- url1',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and createComment twice for two closed dependedIssues',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              isClosed: true,
            },
            basicIssueThree,
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [basicProject, 'fieldId', basicIssueThree],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            basicIssueThree,
            'All depended issues are already closed, dependency field cleared:\n- url1\n- url2',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and createComment when dependedIssue is closed and the issue list came from the incremental cache',
        input: {
          project: basicProject,
          issues: [basicIssueOne, basicIssueTwo, basicIssueThree],
          cacheUsed: true,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [basicProject, 'fieldId', basicIssueTwo],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [
          [basicProject, 'fieldId', basicIssueThree, 'url2'],
        ],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            basicIssueTwo,
            'All depended issues are already closed, dependency field cleared:\n- url1',
          ],
          [
            basicIssueThree,
            'Some depended issues are already closed, removed from dependency field:\n- url1',
          ],
        ],
      },
      {
        name: 'should not call clearProjectField and createComment when dependedIssue is not found and the issue list came from the incremental cache',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url4'],
            },
          ],
          cacheUsed: true,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [],
      },
      {
        name: 'should keep a dependedIssue that is absent from the incremental cache and remove only the closed one',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url1', 'url4'],
            },
          ],
          cacheUsed: true,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [
          [
            basicProject,
            'fieldId',
            { ...basicIssueThree, dependedIssueUrls: ['url1', 'url4'] },
            'url4',
          ],
        ],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            { ...basicIssueThree, dependedIssueUrls: ['url1', 'url4'] },
            'Some depended issues are already closed, removed from dependency field:\n- url1',
          ],
        ],
      },
      {
        name: 'should not call clearProjectField and createComment for a circular dependency when the issue list came from the incremental cache',
        input: {
          project: basicProject,
          issues: [
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url3'],
            },
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url2'],
            },
          ],
          cacheUsed: true,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [],
      },
      {
        name: 'should not call clearProjectField and createComment when target issue is closed',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              isClosed: true,
            },
            {
              ...basicIssueThree,
              isClosed: true,
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [],
      },
      {
        name: 'should call clearProjectField and createComment when dependedIssue depends on each other',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url3'],
            },
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url2'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url3'],
            },
          ],
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url2'],
            },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url3'],
            },
            'Circular dependency removed:\n- url3',
          ],
          [
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url2'],
            },
            'Circular dependency removed:\n- url2',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and createComment when issue depends on own',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url2'],
            },
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url3'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url2'],
            },
          ],
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url3'],
            },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url2'],
            },
            'Circular dependency removed:\n- url2',
          ],
          [
            {
              ...basicIssueThree,
              dependedIssueUrls: ['url3'],
            },
            'Circular dependency removed:\n- url3',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and createComment when issue depends circular',
        input: {
          project: basicProject,
          issues: [
            { ...basicIssueOne, dependedIssueUrls: ['url3'], isClosed: false },
            basicIssueTwo,
            basicIssueThree,
          ],

          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueOne,
              dependedIssueUrls: ['url3'],
              isClosed: false,
            },
          ],
          [basicProject, 'fieldId', basicIssueTwo],
          [basicProject, 'fieldId', basicIssueThree],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            {
              ...basicIssueOne,
              dependedIssueUrls: ['url3'],
              isClosed: false,
            },
            'Circular dependency removed:\n- url3',
          ],
          [basicIssueTwo, 'Circular dependency removed:\n- url1'],
          [basicIssueThree, 'Circular dependency removed:\n- url1\n- url2'],
        ],
      },
      {
        name: 'should call clearProjectField and Icebox comment when depended issue is open and Icebox',
        input: {
          project: basicProject,
          issues: [
            {
              ...mock<Issue>(),
              url: 'url-icebox',
              dependedIssueUrls: [],
              isClosed: false,
              status: ICEBOX_STATUS_NAME,
            },
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url-icebox'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox'] },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox'] },
            'All depended issues are in Icebox, dependency field cleared:\n- url-icebox',
          ],
        ],
      },
      {
        name: 'should call updateProjectTextField with remaining URL and Icebox comment when deps are mix of Icebox and open non-Icebox',
        input: {
          project: basicProject,
          issues: [
            {
              ...mock<Issue>(),
              url: 'url-icebox',
              dependedIssueUrls: [],
              isClosed: false,
              status: ICEBOX_STATUS_NAME,
            },
            {
              ...mock<Issue>(),
              url: 'url-open',
              dependedIssueUrls: [],
              isClosed: false,
              status: 'In Progress',
            },
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url-icebox', 'url-open'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [
          [
            basicProject,
            'fieldId',
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox', 'url-open'] },
            'url-open',
          ],
        ],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox', 'url-open'] },
            'Some depended issues are in Icebox, removed from dependency field:\n- url-icebox',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and both closed and Icebox comments when deps are mix of closed and Icebox',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...mock<Issue>(),
              url: 'url-icebox',
              dependedIssueUrls: [],
              isClosed: false,
              status: ICEBOX_STATUS_NAME,
            },
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url1', 'url-icebox'],
            },
          ],
          cacheUsed: false,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            { ...basicIssueTwo, dependedIssueUrls: ['url1', 'url-icebox'] },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url1', 'url-icebox'] },
            'Some depended issues are already closed, removed from dependency field:\n- url1',
          ],
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url1', 'url-icebox'] },
            'Some depended issues are in Icebox, removed from dependency field:\n- url-icebox',
          ],
        ],
      },
      {
        name: 'should call clearProjectField and Icebox comment when cacheUsed is true and depended issue is Icebox',
        input: {
          project: basicProject,
          issues: [
            {
              ...mock<Issue>(),
              url: 'url-icebox',
              dependedIssueUrls: [],
              isClosed: false,
              status: ICEBOX_STATUS_NAME,
            },
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url-icebox'],
            },
          ],
          cacheUsed: true,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox'] },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox'] },
            'All depended issues are in Icebox, dependency field cleared:\n- url-icebox',
          ],
        ],
      },
      {
        name: 'should not remove dependency URL from allowed external repo when absent from project issues',
        input: {
          project: basicProject,
          issues: [
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
          ],
          cacheUsed: false,
          allowedExternalRepoNameWithOwner: 'allowed-owner/allowed-repo',
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [],
      },
      {
        name: 'should still remove closed project issue URL when allowed external repo URL is also present',
        input: {
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'url1',
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
          ],
          cacheUsed: false,
          allowedExternalRepoNameWithOwner: 'allowed-owner/allowed-repo',
        },
        expectedIssueRepositoryClearProjectFieldCalls: [],
        expectedIssueRepositoryUpdateTextFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'url1',
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
            'https://github.com/allowed-owner/allowed-repo/issues/99',
          ],
        ],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'url1',
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
            'Some depended issues are already closed, removed from dependency field:\n- url1',
          ],
        ],
      },
      {
        name: 'should remove dependency URL from a different external repo even when allowedExternalRepoNameWithOwner is set',
        input: {
          project: basicProject,
          issues: [
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/other-owner/other-repo/issues/99',
              ],
            },
          ],
          cacheUsed: false,
          allowedExternalRepoNameWithOwner: 'allowed-owner/allowed-repo',
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/other-owner/other-repo/issues/99',
              ],
            },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/other-owner/other-repo/issues/99',
              ],
            },
            'Dependency removed:\n- https://github.com/other-owner/other-repo/issues/99',
          ],
        ],
      },
      {
        name: 'should not remove dependency URL from allowed external repo when cacheUsed is false and allowedExternalRepoNameWithOwner is null',
        input: {
          project: basicProject,
          issues: [
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
          ],
          cacheUsed: false,
          allowedExternalRepoNameWithOwner: null,
        },
        expectedIssueRepositoryClearProjectFieldCalls: [
          [
            basicProject,
            'fieldId',
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
          ],
        ],
        expectedIssueRepositoryUpdateTextFieldCalls: [],
        expectedIssueRepositoryCreateCommentCalls: [
          [
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
            'Dependency removed:\n- https://github.com/allowed-owner/allowed-repo/issues/99',
          ],
        ],
      },
    ];
    testCases.forEach(
      ({
        name,
        input,
        expectedIssueRepositoryClearProjectFieldCalls,
        expectedIssueRepositoryUpdateTextFieldCalls,
        expectedIssueRepositoryCreateCommentCalls,
      }) => {
        it(name, async () => {
          jest.clearAllMocks();
          mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue(
            [],
          );
          const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
          await useCase.run(input);
          expect(mockIssueRepository.clearProjectField.mock.calls).toEqual(
            expectedIssueRepositoryClearProjectFieldCalls,
          );
          expect(mockIssueRepository.updateProjectTextField.mock.calls).toEqual(
            expectedIssueRepositoryUpdateTextFieldCalls,
          );
          expect(mockIssueRepository.createComment.mock.calls).toEqual(
            expectedIssueRepositoryCreateCommentCalls,
          );
        });
      },
    );

    describe('not-found dependency removal is unaffected by iterationsExhausted', () => {
      const sameRepoDependingIssueWithIterationsExhausted = {
        ...mock<Issue>(),
        url: 'https://github.com/testowner/testrepo/issues/949',
        org: 'testowner',
        repo: 'testrepo',
        dependedIssueUrls: ['https://github.com/testowner/testrepo/issues/959'],
        isClosed: false,
      };
      const sameRepoDependedIssueUrl =
        'https://github.com/testowner/testrepo/issues/959';
      const iterationsExhaustedAgentReportComment = {
        id: 1,
        author: 'hs-bot-gh-app[bot]',
        body: 'From: :robot: acceptance-tester (model)\n\n```json\n{ "nextStep": null, "iterationsExhausted": true }\n```\n',
        createdAt: new Date('2026-09-17T14:59:07Z'),
      };

      it('should still remove a same-repo depended issue URL absent from project issues when a live GitHub check confirms it exists but is closed, even when last agent report has iterationsExhausted true', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          iterationsExhaustedAgentReportComment,
        ]);
        mockIssueRepository.getIssueOrPullRequestState.mockImplementation(
          async (url) =>
            url === sameRepoDependedIssueUrl
              ? {
                  state: 'closed',
                  merged: false,
                  isPullRequest: false,
                  title: 'x',
                  stateReason: '',
                }
              : Promise.reject(new Error('HTTP 404 Not Found')),
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [sameRepoDependingIssueWithIterationsExhausted],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [
            basicProject,
            'fieldId',
            sameRepoDependingIssueWithIterationsExhausted,
          ],
        ]);
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toEqual([
          [
            sameRepoDependingIssueWithIterationsExhausted,
            `Dependency removed:\n- ${sameRepoDependedIssueUrl}`,
          ],
        ]);
      });

      it('should still remove a same-repo depended issue URL absent from project issues when a live GitHub check confirms it does not exist, even when last agent report has iterationsExhausted true', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          iterationsExhaustedAgentReportComment,
        ]);
        mockIssueRepository.getIssueOrPullRequestState.mockRejectedValue(
          new GitHubConfirmedNotFoundError(sameRepoDependedIssueUrl),
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [sameRepoDependingIssueWithIterationsExhausted],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [
            basicProject,
            'fieldId',
            sameRepoDependingIssueWithIterationsExhausted,
          ],
        ]);
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toEqual([
          [
            sameRepoDependingIssueWithIterationsExhausted,
            `Dependency removed:\n- ${sameRepoDependedIssueUrl}`,
          ],
        ]);
      });

      it('should not remove a same-repo depended issue URL absent from project issues when a live GitHub check confirms it is still open, regardless of last agent report iterationsExhausted true', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          iterationsExhaustedAgentReportComment,
        ]);
        mockIssueRepository.getIssueOrPullRequestState.mockImplementation(
          async (url) =>
            url === sameRepoDependedIssueUrl
              ? {
                  state: 'open',
                  merged: false,
                  isPullRequest: false,
                  title: 'x',
                  stateReason: '',
                }
              : Promise.reject(new Error('HTTP 404 Not Found')),
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [sameRepoDependingIssueWithIterationsExhausted],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toHaveLength(
          0,
        );
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toHaveLength(0);
      });

      it('should still remove a closed board-tracked dependency even when last agent report has iterationsExhausted true', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          iterationsExhaustedAgentReportComment,
        ]);
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url1'],
            },
          ],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [
            basicProject,
            'fieldId',
            { ...basicIssueTwo, dependedIssueUrls: ['url1'] },
          ],
        ]);
        expect(mockIssueRepository.createComment.mock.calls).toEqual([
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url1'] },
            'All depended issues are already closed, dependency field cleared:\n- url1',
          ],
        ]);
      });

      it('should retry once and succeed when createComment first fails with a transient 502 error, backing off via the injected sleep before retrying', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        const mockSleep = jest
          .fn<Promise<void>, [number]>()
          .mockResolvedValue(undefined);
        const retryingUseCase = new ClearDependedIssueURLUseCase(
          mockIssueRepository,
          mockSleep,
        );
        const transientError = Object.assign(
          new Error(
            'Failed to create comment via GitHub REST API: 502 Bad Gateway',
          ),
          { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
        );
        mockIssueRepository.createComment
          .mockRejectedValueOnce(transientError)
          .mockResolvedValueOnce(undefined);

        await retryingUseCase.run({
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url1'],
            },
          ],
          cacheUsed: false,
        });

        expect(mockIssueRepository.createComment).toHaveBeenCalledTimes(2);
        expect(mockSleep).toHaveBeenCalledTimes(1);
      });

      it('should not re-post when createComment first fails with a transient 502 error and a duplicate comment is found on re-check', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments
          .mockResolvedValueOnce([])
          .mockImplementationOnce(async () => [
            {
              id: 1,
              author: 'bot',
              body: mockIssueRepository.createComment.mock.calls[0]?.[1] ?? '',
              createdAt: new Date(),
            },
          ]);
        const mockSleep = jest
          .fn<Promise<void>, [number]>()
          .mockResolvedValue(undefined);
        const retryingUseCase = new ClearDependedIssueURLUseCase(
          mockIssueRepository,
          mockSleep,
        );
        const transientError = Object.assign(
          new Error(
            'Failed to create comment via GitHub REST API: 502 Bad Gateway',
          ),
          { name: 'GitHubCommentCreateHttpError', statusCode: 502 },
        );
        mockIssueRepository.createComment.mockRejectedValueOnce(transientError);

        await retryingUseCase.run({
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url1'],
            },
          ],
          cacheUsed: false,
        });

        expect(mockIssueRepository.createComment).toHaveBeenCalledTimes(1);
        expect(mockSleep).toHaveBeenCalledTimes(1);
      });

      it('should still remove an Icebox board-tracked dependency even when last agent report has iterationsExhausted true', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          iterationsExhaustedAgentReportComment,
        ]);
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [
            {
              ...mock<Issue>(),
              url: 'url-icebox',
              dependedIssueUrls: [],
              isClosed: false,
              status: ICEBOX_STATUS_NAME,
            },
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url-icebox'],
            },
          ],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [
            basicProject,
            'fieldId',
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox'] },
          ],
        ]);
        expect(mockIssueRepository.createComment.mock.calls).toEqual([
          [
            { ...basicIssueTwo, dependedIssueUrls: ['url-icebox'] },
            'All depended issues are in Icebox, dependency field cleared:\n- url-icebox',
          ],
        ]);
      });

      it('should not remove an allowed-external-repo dependency even when last agent report has iterationsExhausted true', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          iterationsExhaustedAgentReportComment,
        ]);
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [
            {
              ...basicIssueTwo,
              dependedIssueUrls: [
                'https://github.com/allowed-owner/allowed-repo/issues/99',
              ],
            },
          ],
          cacheUsed: false,
          allowedExternalRepoNameWithOwner: 'allowed-owner/allowed-repo',
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toHaveLength(
          0,
        );
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toHaveLength(0);
      });

      it('should never remove a not-found dependency URL when cacheUsed is true, even when last agent report has iterationsExhausted true', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([
          iterationsExhaustedAgentReportComment,
        ]);
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [
            basicIssueOne,
            {
              ...basicIssueTwo,
              dependedIssueUrls: ['url4'],
            },
          ],
          cacheUsed: true,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toHaveLength(
          0,
        );
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toHaveLength(0);
      });
    });

    describe('same-repo depended issue live existence check', () => {
      const sameRepoDependingIssue = {
        ...mock<Issue>(),
        url: 'https://github.com/testowner/testrepo/issues/949',
        org: 'testowner',
        repo: 'testrepo',
        dependedIssueUrls: ['https://github.com/testowner/testrepo/issues/959'],
        isClosed: false,
      };
      const sameRepoDependedIssueUrl =
        'https://github.com/testowner/testrepo/issues/959';

      it('should not remove and should not post Dependency removed comment for a same-repo depended issue URL absent from project issues when a live GitHub check confirms it is still open', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        mockIssueRepository.getIssueOrPullRequestState.mockImplementation(
          async (url) =>
            url === sameRepoDependedIssueUrl
              ? {
                  state: 'open',
                  merged: false,
                  isPullRequest: false,
                  title: 'x',
                  stateReason: '',
                }
              : Promise.reject(new Error('HTTP 404 Not Found')),
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [sameRepoDependingIssue],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toHaveLength(
          0,
        );
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toHaveLength(0);
      });

      it('should still remove a same-repo depended issue URL absent from project issues when a live GitHub check confirms it does not exist', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        mockIssueRepository.getIssueOrPullRequestState.mockRejectedValue(
          new GitHubConfirmedNotFoundError(sameRepoDependedIssueUrl),
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [sameRepoDependingIssue],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [basicProject, 'fieldId', sameRepoDependingIssue],
        ]);
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toEqual([
          [
            sameRepoDependingIssue,
            `Dependency removed:\n- ${sameRepoDependedIssueUrl}`,
          ],
        ]);
      });

      it('should still remove a same-repo depended issue URL absent from project issues when a live GitHub check confirms it exists but is closed', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        mockIssueRepository.getIssueOrPullRequestState.mockImplementation(
          async (url) =>
            url === sameRepoDependedIssueUrl
              ? {
                  state: 'closed',
                  merged: false,
                  isPullRequest: false,
                  title: 'x',
                  stateReason: '',
                }
              : Promise.reject(new Error('HTTP 404 Not Found')),
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [sameRepoDependingIssue],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [basicProject, 'fieldId', sameRepoDependingIssue],
        ]);
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toEqual([
          [
            sameRepoDependingIssue,
            `Dependency removed:\n- ${sameRepoDependedIssueUrl}`,
          ],
        ]);
      });

      it('should preserve a same-repo depended issue URL absent from project issues and post no comment when a live GitHub check fails with a transient error unrelated to 404', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        mockIssueRepository.getIssueOrPullRequestState.mockRejectedValue(
          new Error('HTTP 500 Internal Server Error'),
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
        await useCase.run({
          project: basicProject,
          issues: [sameRepoDependingIssue],
          cacheUsed: false,
        });
        expect(mockIssueRepository.clearProjectField.mock.calls).toHaveLength(
          0,
        );
        expect(
          mockIssueRepository.updateProjectTextField.mock.calls,
        ).toHaveLength(0);
        expect(mockIssueRepository.createComment.mock.calls).toHaveLength(0);
      });

      const mixedOutcomeOrderingCases: {
        name: string;
        liveOpenDependedIssueUrl: string;
        liveNotFoundDependedIssueUrl: string;
        dependedIssueUrls: string[];
      }[] = [
        {
          name: 'listed open-then-not-found',
          liveOpenDependedIssueUrl:
            'https://github.com/testowner/testrepo/issues/970',
          liveNotFoundDependedIssueUrl:
            'https://github.com/testowner/testrepo/issues/971',
          dependedIssueUrls: [
            'https://github.com/testowner/testrepo/issues/970',
            'https://github.com/testowner/testrepo/issues/971',
          ],
        },
        {
          name: 'listed not-found-then-open',
          liveOpenDependedIssueUrl:
            'https://github.com/testowner/testrepo/issues/972',
          liveNotFoundDependedIssueUrl:
            'https://github.com/testowner/testrepo/issues/973',
          dependedIssueUrls: [
            'https://github.com/testowner/testrepo/issues/973',
            'https://github.com/testowner/testrepo/issues/972',
          ],
        },
      ];
      it.each(mixedOutcomeOrderingCases)(
        'should keep the live-confirmed-open URL and remove the live-confirmed-not-found URL when a same-repo issue has two absent depended-issue URLs with mixed live-check outcomes in the same run, $name',
        async ({
          liveOpenDependedIssueUrl,
          liveNotFoundDependedIssueUrl,
          dependedIssueUrls,
        }) => {
          jest.clearAllMocks();
          const issueWithMixedOutcomeDependencies = {
            ...sameRepoDependingIssue,
            dependedIssueUrls,
          };
          mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue(
            [],
          );
          mockIssueRepository.getIssueOrPullRequestState.mockImplementation(
            async (url) =>
              url === liveOpenDependedIssueUrl
                ? {
                    state: 'open',
                    merged: false,
                    isPullRequest: false,
                    title: 'x',
                    stateReason: '',
                  }
                : Promise.reject(
                    new GitHubConfirmedNotFoundError(
                      liveNotFoundDependedIssueUrl,
                    ),
                  ),
          );
          const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
          await useCase.run({
            project: basicProject,
            issues: [issueWithMixedOutcomeDependencies],
            cacheUsed: false,
          });
          expect(mockIssueRepository.clearProjectField.mock.calls).toHaveLength(
            0,
          );
          expect(mockIssueRepository.updateProjectTextField.mock.calls).toEqual(
            [
              [
                basicProject,
                'fieldId',
                issueWithMixedOutcomeDependencies,
                liveOpenDependedIssueUrl,
              ],
            ],
          );
          expect(mockIssueRepository.createComment.mock.calls).toEqual([
            [
              issueWithMixedOutcomeDependencies,
              `Dependency removed:\n- ${liveNotFoundDependedIssueUrl}`,
            ],
          ]);
        },
      );

      const nonConfirmedNotFoundLiveCheckErrorCases: {
        name: string;
        dependedIssueUrl: string;
        rejection: Error;
      }[] = [
        {
          name: 'a transient server error (HTTP 500)',
          dependedIssueUrl: sameRepoDependedIssueUrl,
          rejection: new Error('HTTP 500 Internal Server Error'),
        },
        {
          name: 'a rate-limit error (HTTP 429)',
          dependedIssueUrl: sameRepoDependedIssueUrl,
          rejection: new Error('HTTP 429 Too Many Requests'),
        },
        {
          name: 'a network error with no status code',
          dependedIssueUrl: sameRepoDependedIssueUrl,
          rejection: new Error('fetch failed'),
        },
        {
          name: 'a same-repo depended-issue URL whose issue number contains the substring "404"',
          dependedIssueUrl: 'https://github.com/testowner/testrepo/issues/4046',
          rejection: new Error('HTTP 500 Internal Server Error'),
        },
      ];
      it.each(nonConfirmedNotFoundLiveCheckErrorCases)(
        'should preserve a same-repo depended issue URL and post no comment when the live GitHub check fails with $name',
        async ({ dependedIssueUrl, rejection }) => {
          jest.clearAllMocks();
          const issueWithNonConfirmedNotFoundDependency = {
            ...sameRepoDependingIssue,
            dependedIssueUrls: [dependedIssueUrl],
          };
          mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue(
            [],
          );
          mockIssueRepository.getIssueOrPullRequestState.mockRejectedValue(
            rejection,
          );
          const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
          await useCase.run({
            project: basicProject,
            issues: [issueWithNonConfirmedNotFoundDependency],
            cacheUsed: false,
          });
          expect(mockIssueRepository.clearProjectField.mock.calls).toHaveLength(
            0,
          );
          expect(
            mockIssueRepository.updateProjectTextField.mock.calls,
          ).toHaveLength(0);
          expect(mockIssueRepository.createComment.mock.calls).toHaveLength(0);
        },
      );

      describe('depended issue URL field mutation diagnostic logging', () => {
        afterEach(() => {
          jest.restoreAllMocks();
        });

        it('should log operation=clear with the issue URL for the circular-dependency clear mutation', async () => {
          jest.clearAllMocks();
          const consoleLogSpy = jest
            .spyOn(console, 'log')
            .mockImplementation(() => undefined);
          mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue(
            [],
          );
          const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
          await useCase.run({
            project: basicProject,
            issues: [
              {
                ...basicIssueOne,
                dependedIssueUrls: ['url3'],
                isClosed: false,
              },
              basicIssueTwo,
              basicIssueThree,
            ],
            cacheUsed: false,
          });
          expect(
            consoleLogSpy.mock.calls.some(
              (call) =>
                typeof call[0] === 'string' &&
                call[0].includes('operation=clear') &&
                call[0].includes(`issueUrl=${basicIssueTwo.url}`),
            ),
          ).toBe(true);
        });

        it('should log operation=clear with the issue URL for the main clear mutation when nothing remains', async () => {
          jest.clearAllMocks();
          const consoleLogSpy = jest
            .spyOn(console, 'log')
            .mockImplementation(() => undefined);
          mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue(
            [],
          );
          const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
          await useCase.run({
            project: basicProject,
            issues: [
              basicIssueOne,
              {
                ...basicIssueTwo,
                dependedIssueUrls: ['url4'],
              },
              {
                ...basicIssueThree,
                dependedIssueUrls: ['url5', 'url6'],
              },
            ],
            cacheUsed: false,
          });
          expect(
            consoleLogSpy.mock.calls.some(
              (call) =>
                typeof call[0] === 'string' &&
                call[0].includes('operation=clear') &&
                call[0].includes(`issueUrl=${basicIssueTwo.url}`),
            ),
          ).toBe(true);
        });

        it('should log operation=update with the issue URL for the main update mutation when something remains', async () => {
          jest.clearAllMocks();
          const consoleLogSpy = jest
            .spyOn(console, 'log')
            .mockImplementation(() => undefined);
          const liveOpenDependedIssueUrl =
            'https://github.com/testowner/testrepo/issues/970';
          const liveNotFoundDependedIssueUrl =
            'https://github.com/testowner/testrepo/issues/971';
          const issueWithMixedOutcomeDependencies = {
            ...sameRepoDependingIssue,
            dependedIssueUrls: [
              liveOpenDependedIssueUrl,
              liveNotFoundDependedIssueUrl,
            ],
          };
          mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue(
            [],
          );
          mockIssueRepository.getIssueOrPullRequestState.mockImplementation(
            async (url) =>
              url === liveOpenDependedIssueUrl
                ? {
                    state: 'open',
                    merged: false,
                    isPullRequest: false,
                    title: 'x',
                    stateReason: '',
                  }
                : Promise.reject(
                    new GitHubConfirmedNotFoundError(
                      liveNotFoundDependedIssueUrl,
                    ),
                  ),
          );
          const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);
          await useCase.run({
            project: basicProject,
            issues: [issueWithMixedOutcomeDependencies],
            cacheUsed: false,
          });
          expect(
            consoleLogSpy.mock.calls.some(
              (call) =>
                typeof call[0] === 'string' &&
                call[0].includes('operation=update') &&
                call[0].includes(`issueUrl=${sameRepoDependingIssue.url}`),
            ),
          ).toBe(true);
        });
      });
    });

    describe('stale project item isolation and failure aggregation (issue #2789)', () => {
      const isolationProject: Project = {
        ...mock<Project>(),
        dependedIssueUrlSeparatedByComma: {
          name: 'Depended Issue URL Separated By Comma',
          fieldId: 'fieldId',
        },
      };
      const closedBlocker = {
        ...mock<Issue>(),
        url: 'https://github.com/o/r/issues/1',
        dependedIssueUrls: [],
        isClosed: true,
      };
      const buildDependentIssue = (url: string, itemId: string): Issue => ({
        ...mock<Issue>(),
        url,
        itemId,
        dependedIssueUrls: [closedBlocker.url],
        isClosed: false,
      });

      it('skips an issue whose field write fails with StaleProjectItemError, logging it via console.warn with the issue url and stale item id, while the remaining issue in the same run is still processed', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        const staleIssue = buildDependentIssue(
          'https://github.com/o/r/issues/2',
          'item-stale-1',
        );
        const okIssue = buildDependentIssue(
          'https://github.com/o/r/issues/3',
          'item-ok-1',
        );
        const consoleWarnSpy = jest
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        mockIssueRepository.clearProjectField.mockImplementation(
          async (_project, _fieldId, issue) => {
            if (issue.url === staleIssue.url) {
              throw new StaleProjectItemError(staleIssue.itemId);
            }
          },
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);

        await useCase.run({
          project: isolationProject,
          issues: [closedBlocker, staleIssue, okIssue],
          cacheUsed: false,
        });

        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [isolationProject, 'fieldId', staleIssue],
          [isolationProject, 'fieldId', okIssue],
        ]);
        const warnedMessages = consoleWarnSpy.mock.calls.map((call) =>
          call.join(' '),
        );
        expect(
          warnedMessages.some((message) => message.includes(staleIssue.url)),
        ).toBe(true);
        expect(
          warnedMessages.some((message) => message.includes(staleIssue.itemId)),
        ).toBe(true);
        consoleWarnSpy.mockRestore();
      });

      it('collects a non-stale error from one issue, still processes the remaining issue, and surfaces one rejection naming the failing issue and the underlying error', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        const failingIssue = buildDependentIssue(
          'https://github.com/o/r/issues/4',
          'item-fail-1',
        );
        const okIssue = buildDependentIssue(
          'https://github.com/o/r/issues/5',
          'item-ok-2',
        );
        const underlyingError = new Error('GitHub API rate limit exceeded');
        mockIssueRepository.clearProjectField.mockImplementation(
          async (_project, _fieldId, issue) => {
            if (issue.url === failingIssue.url) {
              throw underlyingError;
            }
          },
        );
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);

        const runPromise = useCase.run({
          project: isolationProject,
          issues: [closedBlocker, failingIssue, okIssue],
          cacheUsed: false,
        });

        runPromise.catch(() => {});
        let caughtError: unknown;
        try {
          await runPromise;
        } catch (error) {
          caughtError = error;
        }

        if (!(caughtError instanceof Error)) {
          throw new Error('Expected run() to reject with an Error instance');
        }
        expect(caughtError.message).toContain(failingIssue.url);
        expect(caughtError.message).toContain(underlyingError.message);
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [isolationProject, 'fieldId', failingIssue],
          [isolationProject, 'fieldId', okIssue],
        ]);
      });

      it('resolves normally when no exception occurs (no-op regression check)', async () => {
        jest.clearAllMocks();
        mockIssueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
        const issueA = buildDependentIssue(
          'https://github.com/o/r/issues/6',
          'item-a-1',
        );
        const issueB = buildDependentIssue(
          'https://github.com/o/r/issues/7',
          'item-b-1',
        );
        mockIssueRepository.clearProjectField.mockResolvedValue(undefined);
        const useCase = new ClearDependedIssueURLUseCase(mockIssueRepository);

        await expect(
          useCase.run({
            project: isolationProject,
            issues: [closedBlocker, issueA, issueB],
            cacheUsed: false,
          }),
        ).resolves.toBeUndefined();
        expect(mockIssueRepository.clearProjectField.mock.calls).toEqual([
          [isolationProject, 'fieldId', issueA],
          [isolationProject, 'fieldId', issueB],
        ]);
      });
    });
  });

  describe('removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue', () => {
    const projectWithDependedIssueUrlField: Project = {
      ...mock<Project>(),
      dependedIssueUrlSeparatedByComma: {
        name: 'Depended Issue URL Separated By Comma',
        fieldId: 'fieldId',
      },
    };
    const buildIssue = (
      url: string,
      dependedIssueUrls: string[],
      isClosed: boolean,
      status: string | null,
    ): Issue => ({
      ...mock<Issue>(),
      url,
      dependedIssueUrls,
      isClosed,
      status,
    });
    const recordIssueRepositoryCalls = (
      issueRepository: MockProxy<IssueRepository>,
    ) => ({
      clearProjectField: issueRepository.clearProjectField.mock.calls.map(
        ([, fieldId, issue]) => [fieldId, issue.url],
      ),
      updateProjectTextField:
        issueRepository.updateProjectTextField.mock.calls.map(
          ([, fieldId, issue, text]) => [fieldId, issue.url, text],
        ),
      createComment: issueRepository.createComment.mock.calls.map(
        ([issue, body]) => [issue.url, body],
      ),
      getIssueOrPullRequestComments:
        issueRepository.getIssueOrPullRequestComments.mock.calls.map(
          ([url]) => url,
        ),
    });
    const noCalls: ReturnType<typeof recordIssueRepositoryCalls> = {
      clearProjectField: [],
      updateProjectTextField: [],
      createComment: [],
      getIssueOrPullRequestComments: [],
    };
    const createIssueRepository = (): MockProxy<IssueRepository> => {
      const issueRepository = mock<IssueRepository>();
      issueRepository.getIssueOrPullRequestComments.mockResolvedValue([]);
      return issueRepository;
    };

    const testCases: {
      name: string;
      project: Project;
      issues: Issue[];
      expectedCalls: ReturnType<typeof recordIssueRepositoryCalls>;
    }[] = [
      {
        name: 'clears the field and posts the all-closed comment when the only depended issue is closed',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('blocker', [], true, 'Done'),
          buildIssue('dependent', ['blocker'], false, 'Awaiting Workspace'),
        ],
        expectedCalls: {
          ...noCalls,
          clearProjectField: [['fieldId', 'dependent']],
          createComment: [
            [
              'dependent',
              'All depended issues are already closed, dependency field cleared:\n- blocker',
            ],
          ],
          getIssueOrPullRequestComments: ['dependent'],
        },
      },
      {
        name: 'keeps the open depended issue URL and posts the some-closed comment when one depended issue is closed and another is open',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('closed-blocker', [], true, 'Done'),
          buildIssue('open-blocker', [], false, 'In Progress'),
          buildIssue(
            'dependent',
            ['closed-blocker', 'open-blocker'],
            false,
            'Awaiting Workspace',
          ),
        ],
        expectedCalls: {
          ...noCalls,
          updateProjectTextField: [['fieldId', 'dependent', 'open-blocker']],
          createComment: [
            [
              'dependent',
              'Some depended issues are already closed, removed from dependency field:\n- closed-blocker',
            ],
          ],
          getIssueOrPullRequestComments: ['dependent'],
        },
      },
      {
        name: 'clears the field with one write and posts the closed and Icebox comments when one depended issue is closed and another is in Icebox',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('closed-blocker', [], true, 'Done'),
          buildIssue('icebox-blocker', [], false, ICEBOX_STATUS_NAME),
          buildIssue(
            'dependent',
            ['closed-blocker', 'icebox-blocker'],
            false,
            'Awaiting Workspace',
          ),
        ],
        expectedCalls: {
          ...noCalls,
          clearProjectField: [['fieldId', 'dependent']],
          createComment: [
            [
              'dependent',
              'Some depended issues are already closed, removed from dependency field:\n- closed-blocker',
            ],
            [
              'dependent',
              'Some depended issues are in Icebox, removed from dependency field:\n- icebox-blocker',
            ],
          ],
          getIssueOrPullRequestComments: ['dependent', 'dependent'],
        },
      },
      {
        name: 'keeps a depended issue URL that is absent from the issue list next to the removed closed one and reads no agent report',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('closed-blocker', [], true, 'Done'),
          buildIssue(
            'dependent',
            ['closed-blocker', 'absent-blocker'],
            false,
            'Awaiting Workspace',
          ),
        ],
        expectedCalls: {
          ...noCalls,
          updateProjectTextField: [['fieldId', 'dependent', 'absent-blocker']],
          createComment: [
            [
              'dependent',
              'Some depended issues are already closed, removed from dependency field:\n- closed-blocker',
            ],
          ],
          getIssueOrPullRequestComments: ['dependent'],
        },
      },
      {
        name: 'calls no repository method when the only depended issue is open and in Icebox',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('blocker', [], false, ICEBOX_STATUS_NAME),
          buildIssue('dependent', ['blocker'], false, 'Awaiting Workspace'),
        ],
        expectedCalls: noCalls,
      },
      {
        name: 'calls no repository method when the depended issue is open and not in Icebox',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('blocker', [], false, 'In Progress'),
          buildIssue('dependent', ['blocker'], false, 'Awaiting Workspace'),
        ],
        expectedCalls: noCalls,
      },
      {
        name: 'calls no repository method when the depended issue is absent from the issue list',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue(
            'dependent',
            ['absent-blocker'],
            false,
            'Awaiting Workspace',
          ),
        ],
        expectedCalls: noCalls,
      },
      {
        name: 'calls no repository method when two open issues depend on each other',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('first', ['second'], false, 'Awaiting Workspace'),
          buildIssue('second', ['first'], false, 'Awaiting Workspace'),
        ],
        expectedCalls: noCalls,
      },
      {
        name: 'calls no repository method when the dependent issue itself is closed',
        project: projectWithDependedIssueUrlField,
        issues: [
          buildIssue('blocker', [], true, 'Done'),
          buildIssue('dependent', ['blocker'], true, 'Done'),
        ],
        expectedCalls: noCalls,
      },
      {
        name: 'calls no repository method when the project has no depended issue URL field',
        project: {
          ...projectWithDependedIssueUrlField,
          dependedIssueUrlSeparatedByComma: null,
        },
        issues: [
          buildIssue('blocker', [], true, 'Done'),
          buildIssue('dependent', ['blocker'], false, 'Awaiting Workspace'),
        ],
        expectedCalls: noCalls,
      },
    ];
    it.each(testCases)('$name', async ({ project, issues, expectedCalls }) => {
      const issueRepository = createIssueRepository();
      const useCase = new ClearDependedIssueURLUseCase(issueRepository);

      await useCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue(
        { project, issues },
      );

      expect(recordIssueRepositoryCalls(issueRepository)).toEqual(
        expectedCalls,
      );
    });

    const issueListsWithClosedDependedIssue: {
      name: string;
      issues: Issue[];
    }[] = [
      {
        name: 'the only depended issue is closed',
        issues: [
          buildIssue('blocker', [], true, 'Done'),
          buildIssue('dependent', ['blocker'], false, 'Awaiting Workspace'),
        ],
      },
      {
        name: 'one depended issue is closed and another is open',
        issues: [
          buildIssue('closed-blocker', [], true, 'Done'),
          buildIssue('open-blocker', [], false, 'In Progress'),
          buildIssue(
            'dependent',
            ['closed-blocker', 'open-blocker'],
            false,
            'Awaiting Workspace',
          ),
        ],
      },
      {
        name: 'one depended issue is closed and another is in Icebox',
        issues: [
          buildIssue('closed-blocker', [], true, 'Done'),
          buildIssue('icebox-blocker', [], false, ICEBOX_STATUS_NAME),
          buildIssue(
            'dependent',
            ['closed-blocker', 'icebox-blocker'],
            false,
            'Awaiting Workspace',
          ),
        ],
      },
      {
        name: 'one depended issue is closed and another is absent from the issue list',
        issues: [
          buildIssue('closed-blocker', [], true, 'Done'),
          buildIssue(
            'dependent',
            ['closed-blocker', 'absent-blocker'],
            false,
            'Awaiting Workspace',
          ),
        ],
      },
    ];
    it.each(issueListsWithClosedDependedIssue)(
      'makes exactly the repository calls that run makes with a cached issue list when $name',
      async ({ issues }) => {
        const fastCycleRepository = createIssueRepository();
        const slowSweepRepository = createIssueRepository();

        await new ClearDependedIssueURLUseCase(
          fastCycleRepository,
        ).removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue({
          project: projectWithDependedIssueUrlField,
          issues,
        });
        await new ClearDependedIssueURLUseCase(slowSweepRepository).run({
          project: projectWithDependedIssueUrlField,
          issues,
          cacheUsed: true,
        });

        expect(recordIssueRepositoryCalls(fastCycleRepository)).toEqual(
          recordIssueRepositoryCalls(slowSweepRepository),
        );
      },
    );

    it('still removes the closed depended issue URL of the next issue and then rejects naming the issue whose removal failed when one field write fails', async () => {
      const issueRepository = createIssueRepository();
      issueRepository.clearProjectField.mockImplementation(
        async (_project, _fieldId, issue) => {
          if (issue.url === 'first-dependent') {
            throw new Error('clear mutation failed');
          }
        },
      );
      const useCase = new ClearDependedIssueURLUseCase(issueRepository);

      await expect(
        useCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue(
          {
            project: projectWithDependedIssueUrlField,
            issues: [
              buildIssue('blocker', [], true, 'Done'),
              buildIssue(
                'first-dependent',
                ['blocker'],
                false,
                'Awaiting Workspace',
              ),
              buildIssue(
                'second-dependent',
                ['blocker'],
                false,
                'Awaiting Workspace',
              ),
            ],
          },
        ),
      ).rejects.toThrow(
        'Failed to remove resolved depended issue URLs from 1 issue(s): first-dependent: clear mutation failed',
      );

      expect(recordIssueRepositoryCalls(issueRepository)).toEqual({
        ...noCalls,
        clearProjectField: [
          ['fieldId', 'first-dependent'],
          ['fieldId', 'second-dependent'],
        ],
        createComment: [
          [
            'second-dependent',
            'All depended issues are already closed, dependency field cleared:\n- blocker',
          ],
        ],
        getIssueOrPullRequestComments: ['second-dependent'],
      });
    });

    it('names every issue whose removal failed, with a failure that is not an Error instance written as text', async () => {
      const issueRepository = createIssueRepository();
      issueRepository.clearProjectField
        .mockRejectedValueOnce(new Error('clear mutation failed'))
        .mockRejectedValueOnce('unexpected rejection value');
      const useCase = new ClearDependedIssueURLUseCase(issueRepository);

      await expect(
        useCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue(
          {
            project: projectWithDependedIssueUrlField,
            issues: [
              buildIssue('blocker', [], true, 'Done'),
              buildIssue(
                'first-dependent',
                ['blocker'],
                false,
                'Awaiting Workspace',
              ),
              buildIssue(
                'second-dependent',
                ['blocker'],
                false,
                'Awaiting Workspace',
              ),
            ],
          },
        ),
      ).rejects.toThrow(
        'Failed to remove resolved depended issue URLs from 2 issue(s): first-dependent: clear mutation failed; second-dependent: unexpected rejection value',
      );
      expect(issueRepository.createComment).not.toHaveBeenCalled();
    });

    it('resolves without throwing when the only failures across all issues are StaleProjectItemError, logging a warning naming each issue url and stale item id', async () => {
      const issueRepository = createIssueRepository();
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const firstStaleIssue = {
        ...buildIssue(
          'first-stale-dependent',
          ['blocker'],
          false,
          'Awaiting Workspace',
        ),
        itemId: 'item-stale-1',
      };
      const secondStaleIssue = {
        ...buildIssue(
          'second-stale-dependent',
          ['blocker'],
          false,
          'Awaiting Workspace',
        ),
        itemId: 'item-stale-2',
      };
      issueRepository.clearProjectField.mockImplementation(
        async (_project, _fieldId, issue) => {
          if (issue.url === firstStaleIssue.url) {
            throw new StaleProjectItemError(firstStaleIssue.itemId);
          }
          if (issue.url === secondStaleIssue.url) {
            throw new StaleProjectItemError(secondStaleIssue.itemId);
          }
        },
      );
      const useCase = new ClearDependedIssueURLUseCase(issueRepository);

      await expect(
        useCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue(
          {
            project: projectWithDependedIssueUrlField,
            issues: [
              buildIssue('blocker', [], true, 'Done'),
              firstStaleIssue,
              secondStaleIssue,
            ],
          },
        ),
      ).resolves.toBeUndefined();

      const warnedMessages = consoleWarnSpy.mock.calls.map((call) =>
        call.join(' '),
      );
      for (const staleIssue of [firstStaleIssue, secondStaleIssue]) {
        expect(
          warnedMessages.some((message) => message.includes(staleIssue.url)),
        ).toBe(true);
        expect(
          warnedMessages.some((message) => message.includes(staleIssue.itemId)),
        ).toBe(true);
      }
      consoleWarnSpy.mockRestore();
    });

    it('still throws an aggregate error naming only the non-stale issue when a StaleProjectItemError and a non-stale error occur together', async () => {
      const issueRepository = createIssueRepository();
      const consoleWarnSpy = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const staleIssue = {
        ...buildIssue(
          'stale-dependent',
          ['blocker'],
          false,
          'Awaiting Workspace',
        ),
        itemId: 'item-stale-3',
      };
      issueRepository.clearProjectField.mockImplementation(
        async (_project, _fieldId, issue) => {
          if (issue.url === staleIssue.url) {
            throw new StaleProjectItemError(staleIssue.itemId);
          }
          if (issue.url === 'failing-dependent') {
            throw new Error('clear mutation failed');
          }
        },
      );
      const useCase = new ClearDependedIssueURLUseCase(issueRepository);

      await expect(
        useCase.removeResolvedDependedIssueUrlsFromIssuesWithClosedDependedIssue(
          {
            project: projectWithDependedIssueUrlField,
            issues: [
              buildIssue('blocker', [], true, 'Done'),
              staleIssue,
              buildIssue(
                'failing-dependent',
                ['blocker'],
                false,
                'Awaiting Workspace',
              ),
              buildIssue(
                'ok-dependent',
                ['blocker'],
                false,
                'Awaiting Workspace',
              ),
            ],
          },
        ),
      ).rejects.toThrow(
        'Failed to remove resolved depended issue URLs from 1 issue(s): failing-dependent: clear mutation failed',
      );

      const warnedMessages = consoleWarnSpy.mock.calls.map((call) =>
        call.join(' '),
      );
      expect(
        warnedMessages.some((message) => message.includes(staleIssue.url)),
      ).toBe(true);
      expect(
        warnedMessages.some((message) => message.includes(staleIssue.itemId)),
      ).toBe(true);
      expect(recordIssueRepositoryCalls(issueRepository)).toEqual({
        ...noCalls,
        clearProjectField: [
          ['fieldId', 'stale-dependent'],
          ['fieldId', 'failing-dependent'],
          ['fieldId', 'ok-dependent'],
        ],
        createComment: [
          [
            'ok-dependent',
            'All depended issues are already closed, dependency field cleared:\n- blocker',
          ],
        ],
        getIssueOrPullRequestComments: ['ok-dependent'],
      });
      consoleWarnSpy.mockRestore();
    });
  });
});

// import { Issue } from '../entities/Issue';
// import { IssueRepository } from './adapter-interfaces/IssueRepository';
// import { Project } from '../entities/Project';
//
// export class ClearDependedIssueURLUseCase {
//   constructor(
//     readonly issueRepository: Pick<IssueRepository, 'clearProjectField' | 'createComment'>,
//   ) {}
//
//   run = async (input: {
//     project: Project;
//     issues: Issue[];
//     cacheUsed: boolean;
//   }): Promise<void> => {
//     const dependedIssueUrlSeparatedByComma      = input.project.dependedIssueUrlSeparatedByComma;
//     if (!dependedIssueUrlSeparatedByComma || input.cacheUsed) {
//       return;
//     }
//     for (const issue of input.issues) {
//       if (issue.dependedIssueUrls.length <= 0 || issue.isClosed) {
//         continue;
//       }
//       for(const dependedIssueUrl of issue.dependedIssueUrls) {
//         const dependedIssue = input.issues.find(issue => issue.url === dependedIssueUrl);
//         if (!dependedIssue) {
//           continue;
//         }else if (!dependedIssue.isClosed){
//           continue;
//         }
//         await this.issueRepository.clearProjectField(
//           input.project,
//           dependedIssueUrlSeparatedByComma.fieldId,
//           issue,
//         );
//         await this.issueRepository.createComment(
//           issue,
//           `Depended issue ${dependedIssueUrl} is closed.`
//         );
//         await new Promise((resolve) => setTimeout(resolve, 5000));
//       }
//     }
//   };
// }

// import { Issue } from '../entities/Issue';
// import { Member } from '../entities/Member';
// import { IssueRepository } from './adapter-interfaces/IssueRepository';
// import {
//   GenerateWorkingTimeReportUseCase,
//   WorkingReportTimelineEvent,
// } from './GenerateWorkingTimeReportUseCase';
// import { SpreadsheetRepository } from './adapter-interfaces/SpreadsheetRepository';
// import { DateRepository } from './adapter-interfaces/DateRepository';
// import { mock } from 'jest-mock-extended';
//
// describe('GenerateWorkingTimeReportUseCase', () => {
//   jest.setTimeout(30 * 1000);
//   const mockIssueRepository = mock<IssueRepository>();
//   const mockSpreadsheetRepository = mock<SpreadsheetRepository>();
//   const mockDateRepository = mock<DateRepository>();
//
//   const useCase = new GenerateWorkingTimeReportUseCase(
//     mockIssueRepository,
//     mockSpreadsheetRepository,
//     mockDateRepository,
//   );
//   describe('getWorkingReportIssueTemplate', () => {
//     interface TestCase {
//       name: string;
//       input: {
//         reportIssueTemplate?: string;
//         manager: Member['name'];
//         spreadsheetUrl: string;
//       };
//       expected: string;
//     }
//
//     const testCases: TestCase[] = [
//       {
//         name: 'should return custom template when provided',
//         input: {
//           reportIssueTemplate: 'Custom template for {AUTHOR}',
//           manager: 'manager1',
//           spreadsheetUrl: 'https://example.com',
//         },
//         expected: 'Custom template for {AUTHOR}',
//       },
//       {
//         name: 'should return default template when no custom template provided',
//         input: {
//           manager: 'manager1',
//           spreadsheetUrl: 'https://example.com',
//         },
//         expected: `
// Please confirm each working time and total working time and assign to  :bow:
// Fix warnings if you have :warning: mark in Detail section.
// If you have any questions, please put comment and assign to @manager1 :pray:
//
// ## Working report for {AUTHOR} on {DATE_WITH_DAY_OF_WEEK}
// ### Total
// \`\`\`
// {TOTAL_WORKING_TIME_HHMM}
// \`\`\`
//
// ### Detail
// {TIMELINE_DETAILS}
//
// Summary of working report: https://example.com
// `,
//       },
//     ];
//
//     testCases.forEach(({ name, input, expected }) => {
//       it(name, async () => {
//         const result = await useCase.getWorkingReportIssueTemplate(input);
//         expect(result).toBe(expected);
//       });
//     });
//   });
//
//   describe('filterTimelineAndSortByAuthor', () => {
//     interface TestCase {
//       name: string;
//       input: {
//         issues: Issue[];
//         targetDate: Date;
//         author: Member['name'];
//         workingTimeThresholdHour: number;
//       };
//       expected: WorkingReportTimelineEvent[];
//     }
//
//     const testCases: TestCase[] = [
//       {
//         name: 'should filter and sort timeline events correctly',
//         input: {
//           issues: [
//             {
//               nameWithOwner: 'org/repo',
//               number: 1,
//               title: 'Issue 1',
//               state: 'OPEN',
//               url: 'https://example.com/1',
//               assignees: ['user1'],
//               labels: [],
//               workingTimeline: [
//                 {
//                   author: 'user1',
//                   startedAt: new Date('2024-01-01T09:00:00Z'),
//                   endedAt: new Date('2024-01-01T12:00:00Z'),
//                   durationMinutes: 180,
//                 },
//               ],
//               status: 'In Progress',
//               story: 'test story',
//               nextActionDate: new Date('2024-01-02'),
//               nextActionHour: 10,
//               estimationMinutes: 180,
//               org: 'org',
//               repo: 'repo',
//               body: 'test body',
//               itemId: 'itemId',
//               isPr: false,
//             },
//           ],
//           targetDate: new Date('2024-01-01'),
//           author: 'user1',
//           workingTimeThresholdHour: 6,
//         },
//         expected: [
//           {
//             issueUrl: 'https://example.com/1',
//             startHhmm: '09:00',
//             endHhmm: '12:00',
//             durationHhmm: '03:00',
//             warnings: [],
//             labels: [],
//             nameWithOwner: 'org/repo',
//             issueTitle: 'Issue 1',
//           },
//         ],
//       },
//     ];
//
//     testCases.forEach(({ name, input, expected }) => {
//       it(name, () => {
//         const result = useCase.filterTimelineAndSortByAuthor(
//           input.issues,
//           input.targetDate,
//           input.author,
//           input.workingTimeThresholdHour,
//         );
//         expect(result).toEqual(expected);
//       });
//     });
//   });
//
//   describe('convertIsoToHhmm', () => {
//     interface TestCase {
//       name: string;
//       input: string;
//       expected: string;
//     }
//
//     const testCases: TestCase[] = [
//       {
//         name: 'should convert ISO string to HH:mm format',
//         input: '2024-01-01T09:30:00Z',
//         expected: '09:30',
//       },
//       {
//         name: 'should pad single digit hours and minutes',
//         input: '2024-01-01T05:05:00Z',
//         expected: '05:05',
//       },
//     ];
//
//     testCases.forEach(({ name, input, expected }) => {
//       it(name, () => {
//         const result = useCase.convertIsoToHhmm(input);
//         expect(result).toBe(expected);
//       });
//     });
//   });
//
//   describe('calculateDuration', () => {
//     interface TestCase {
//       name: string;
//       input: {
//         startIsoString: string;
//         endIsoString: string;
//       };
//       expected: string;
//     }
//
//     const testCases: TestCase[] = [
//       {
//         name: 'should calculate duration correctly',
//         input: {
//           startIsoString: '2024-01-01T09:00:00Z',
//           endIsoString: '2024-01-01T12:30:00Z',
//         },
//         expected: '03:30',
//       },
//       {
//         name: 'should handle same hour different minutes',
//         input: {
//           startIsoString: '2024-01-01T09:00:00Z',
//           endIsoString: '2024-01-01T09:30:00Z',
//         },
//         expected: '00:30',
//       },
//     ];
//
//     testCases.forEach(({ name, input, expected }) => {
//       it(name, () => {
//         const result = useCase.calculateDuration(
//           input.startIsoString,
//           input.endIsoString,
//         );
//         expect(result).toBe(expected);
//       });
//     });
//   });
//
//   describe('calculateTotalHhmm', () => {
//     interface TestCase {
//       name: string;
//       input: WorkingReportTimelineEvent[];
//       expected: string;
//     }
//
//     const testCases: TestCase[] = [
//       {
//         name: 'should calculate total duration correctly',
//         input: [
//           {
//             issueUrl: 'https://example.com/1',
//             startHhmm: '09:00',
//             endHhmm: '12:00',
//             durationHhmm: '03:00',
//             warnings: [],
//             labels: [],
//             issueTitle: 'Issue 1',
//             nameWithOwner: 'org/repo',
//           },
//           {
//             issueUrl: 'https://example.com/2',
//             startHhmm: '13:00',
//             endHhmm: '15:30',
//             durationHhmm: '02:30',
//             warnings: [],
//             labels: [],
//             issueTitle: 'Issue 2',
//             nameWithOwner: 'org/repo',
//           },
//         ],
//         expected: '05:30',
//       },
//     ];
//
//     testCases.forEach(({ name, input, expected }) => {
//       it(name, () => {
//         mockDateRepository.formatDurationToHHMM.mockImplementation(
//           (durationMinutes: number) => {
//             if (durationMinutes === 330) return '05:30';
//             return '';
//           },
//         );
//         const result = useCase.calculateTotalHhmm(input);
//         expect(result).toBe(expected);
//       });
//     });
//   });
//
//   describe('applyReplacementToTemplate', () => {
//     interface TestCase {
//       name: string;
//       input: {
//         template: string;
//         replacement: Record<string, string>;
//       };
//       expected: string | Error;
//     }
//
//     const testCases: TestCase[] = [
//       {
//         name: 'should replace all placeholders correctly',
//         input: {
//           template: 'Hello {NAME}, your score is {SCORE}',
//           replacement: {
//             NAME: 'John',
//             SCORE: '100',
//           },
//         },
//         expected: 'Hello John, your score is 100',
//       },
//       {
//         name: 'should throw error for unknown placeholders',
//         input: {
//           template: 'Hello {NAME}, your score is {UNKNOWN}',
//           replacement: {
//             NAME: 'John',
//           },
//         },
//         expected: new Error('Failed to replace. Unknown keys: UNKNOWN'),
//       },
//     ];
//
//     testCases.forEach(({ name, input, expected }) => {
//       it(name, () => {
//         if (expected instanceof Error) {
//           expect(() => useCase.applyReplacementToTemplate(input)).toThrowError(
//             expected.message,
//           );
//         } else {
//           const result = useCase.applyReplacementToTemplate(input);
//           expect(result).toBe(expected);
//         }
//       });
//     });
//   });
//
//   describe('run', () => {
//     interface TestCase {
//       name: string;
//       input: Parameters<GenerateWorkingTimeReportUseCase['run']>[0];
//       expectedCalls: number;
//     }
//
//     const testCases: TestCase[] = [
//       {
//         name: 'should create issues for all members',
//         input: {
//           issues: [
//             {
//               nameWithOwner: 'org/repo',
//               number: 1,
//               title: 'Issue 1',
//               state: 'OPEN',
//               url: 'https://example.com/1',
//               assignees: ['user1'],
//               labels: [],
//               workingTimeline: [
//                 {
//                   author: 'user1',
//                   startedAt: new Date(),
//                   endedAt: new Date(),
//                   durationMinutes: 60,
//                 },
//               ],
//               status: 'In Progress',
//               story: 'test story',
//               nextActionDate: new Date(),
//               nextActionHour: 10,
//               estimationMinutes: 60,
//               org: 'org',
//               repo: 'repo',
//               body: 'test body',
//               itemId: 'itemId',
//               isPr: false,
//             },
//           ],
//           members: ['user1', 'user2'],
//           manager: 'manager1',
//           spreadsheetUrl: 'https://example.com',
//           org: 'testOrg',
//           repo: 'testRepo',
//           reportIssueLabels: ['report'],
//           warningThresholdHour: 6,
//           targetDate: new Date(),
//         },
//         expectedCalls: 2,
//       },
//     ];
//
//     testCases.forEach(({ name, input, expectedCalls }) => {
//       it(name, async () => {
//         await useCase.run(input);
//         expect(mockIssueRepository.createNewIssue).toHaveBeenCalledTimes(
//           expectedCalls,
//         );
//       });
//     });
//   });
// });

describe('ClearDependedIssueURLUseCase race conditions', () => {
  it('preserves a blocker added after the daemon read the issue', async () => {
    const daemonIssue = {
      ...mock<Issue>(),
      url: 'https://github.com/example/repo/issues/1',
      dependedIssueUrls: ['https://github.com/other/repo/issues/2'],
      isClosed: false,
    };
    const liveIssue = {
      ...daemonIssue,
      dependedIssueUrls: [
        'https://github.com/other/repo/issues/2',
        'https://github.com/other/repo/issues/3',
      ],
    };
    const repository = {
      clearProjectField: jest.fn(
        async (_project: Project, _fieldId: string, issue: Issue) => {
          liveIssue.dependedIssueUrls = issue.dependedIssueUrls;
        },
      ),
      createComment: jest.fn().mockResolvedValue(undefined),
      updateProjectTextField: jest.fn().mockResolvedValue(undefined),
      getIssueOrPullRequestComments: jest.fn().mockResolvedValue([]),
      getIssueOrPullRequestState: jest.fn(),
    };
    const project = {
      ...mock<Project>(),
      dependedIssueUrlSeparatedByComma: {
        name: 'Dependencies',
        fieldId: 'field-id',
      },
    };

    await new ClearDependedIssueURLUseCase(repository).run({
      project,
      issues: [liveIssue],
      cacheUsed: false,
    });

    expect(liveIssue.dependedIssueUrls).toEqual([
      'https://github.com/other/repo/issues/2',
      'https://github.com/other/repo/issues/3',
    ]);
  });
});

describe('ClearDependedIssueURLUseCase aggregate contract', () => {
  it('rejects with an AggregateError containing the original failures and preserves the joined message', async () => {
    const repository = mock<IssueRepository>();
    repository.getIssueOrPullRequestComments.mockResolvedValue([]);
    repository.createComment.mockResolvedValue(undefined);
    const firstError = new Error(
      'Something went wrong while executing your query on 2026-12-10T17:07:44Z',
    );
    const secondError = new Error('Validation Failed');
    repository.clearProjectField
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError);
    const project = {
      ...mock<Project>(),
      url: 'https://github.com/example-user/projects/1',
      dependedIssueUrlSeparatedByComma: {
        name: 'Dependencies',
        fieldId: 'field-id',
      },
    };
    const issues = [
      {
        ...mock<Issue>(),
        url: 'https://github.com/example-org/example-repo/issues/1',
        dependedIssueUrls: [
          'https://github.com/example-org/other-repo/issues/1',
        ],
        isClosed: false,
      },
      {
        ...mock<Issue>(),
        url: 'https://github.com/example-org/example-repo/issues/2',
        dependedIssueUrls: [
          'https://github.com/example-org/other-repo/issues/2',
        ],
        isClosed: false,
      },
    ];
    const useCase = new ClearDependedIssueURLUseCase(repository);

    const rejection = await useCase
      .run({ project, issues, cacheUsed: false })
      .catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(AggregateError);
    if (!(rejection instanceof AggregateError)) {
      throw new Error('Expected an AggregateError');
    }
    expect(rejection.errors).toEqual([firstError, secondError]);
    expect(rejection.message).toBe(
      'Failed to clear depended issue URL for 2 issue(s): https://github.com/example-org/example-repo/issues/1: Something went wrong while executing your query on 2026-12-10T17:07:44Z; https://github.com/example-org/example-repo/issues/2: Validation Failed',
    );
  });
});
