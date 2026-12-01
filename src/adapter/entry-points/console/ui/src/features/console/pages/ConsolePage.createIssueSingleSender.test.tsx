// Authored by the developer agent's implementer (not the test author) for the
// production double send of one create action id (10:02:00.053 and .692 in
// tdpm-console-9980.log). The live submit and the persisted replay of the same
// action both call createIssueWithAttachments with that action id.
import {
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
} from './ConsolePage';

const CREATE_PATH = '/api/createissue';

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
  json: async () => body,
});

const settleTicks = async (): Promise<void> => {
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

describe('createIssueWithAttachments with one action id from two senders', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('sends the create request once while the first send is still in flight, and both calls settle on that one creation', async () => {
    const createBodies: string[] = [];
    let answerFirstCreate: ((value: unknown) => void) | null = null;
    global.fetch = jest.fn((url: string, init?: RequestInit) => {
      if (url !== CREATE_PATH) {
        return Promise.reject(new Error(`unexpected request to ${url}`));
      }
      createBodies.push(String(init?.body));
      if (createBodies.length === 1) {
        return new Promise((resolve) => {
          answerFirstCreate = resolve;
        });
      }
      return Promise.resolve(
        jsonResponse(200, {
          ok: true,
          issueUrl: 'https://github.com/a/b/issues/2',
        }),
      );
    }) as unknown as typeof fetch;

    const params = {
      title: 'Same action task',
      storyName: '',
      agentOptionId: null,
      body: null,
      files: [],
    };
    const liveProgress = createEmptyAttachmentSubmissionProgress();
    liveProgress.actionId = 'same-action-double-send';
    const replayProgress = createEmptyAttachmentSubmissionProgress();
    replayProgress.actionId = 'same-action-double-send';

    const live = createIssueWithAttachments(
      'acme',
      'a/b',
      params,
      liveProgress,
    );
    await settleTicks();
    const replay = createIssueWithAttachments(
      'acme',
      'a/b',
      params,
      replayProgress,
    );
    await settleTicks();
    const createsWhileFirstInFlight = createBodies.length;

    if (answerFirstCreate === null) {
      throw new Error('the first create request was not sent');
    }
    (answerFirstCreate as (value: unknown) => void)(
      jsonResponse(200, {
        ok: true,
        issueUrl: 'https://github.com/a/b/issues/2',
      }),
    );
    await Promise.all([live, replay]);

    expect({
      createsWhileFirstInFlight,
      createsTotal: createBodies.length,
    }).toEqual({ createsWhileFirstInFlight: 1, createsTotal: 1 });
  });
});
