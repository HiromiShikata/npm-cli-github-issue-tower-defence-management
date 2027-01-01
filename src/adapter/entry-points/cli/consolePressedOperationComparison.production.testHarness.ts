import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { StartWebServerOptions } from '../console/webServer';

export const mockCapturedOptions: StartWebServerOptions[] = [];

export const issueUrl = 'https://github.com/example/repository/issues/42';
export const consoleToken = 'console-access-token';

export type Kind = 'title' | 'commentBody';

export const scenarios: Record<
  Kind,
  { path: string; request: Record<string, unknown>; seenKey: string }
> = {
  title: {
    path: '/api/renameissue',
    request: { issueUrl, newTitle: 'desired value' },
    seenKey: 'seenTitle',
  },
  commentBody: {
    path: '/api/issuecommentbody',
    request: { issueUrl, commentId: 7, body: 'desired value' },
    seenKey: 'seenCommentBody',
  },
};

type Outcome = {
  outcome: string;
  live: string;
  seenValue: string;
  seen: boolean;
  writes: number;
  records: number;
};

export type ReplayCase = Outcome & {
  kind: Kind;
  limited: 'every request' | 'writes only';
};

const outcomes: Outcome[] = [
  {
    outcome: 'unchanged',
    live: 'press value',
    seenValue: 'press value',
    seen: true,
    writes: 1,
    records: 0,
  },
  {
    outcome: 'changed',
    live: 'later value',
    seenValue: 'press value',
    seen: true,
    writes: 0,
    records: 1,
  },
  {
    outcome: 'already desired',
    live: 'desired value',
    seenValue: 'press value',
    seen: true,
    writes: 0,
    records: 1,
  },
  {
    outcome: 'press-time, live, and intended values equal',
    live: 'desired value',
    seenValue: 'desired value',
    seen: true,
    writes: 1,
    records: 0,
  },
  {
    outcome: 'without a seen value',
    live: 'later value',
    seenValue: 'press value',
    seen: false,
    writes: 1,
    records: 0,
  },
];

const kinds: Kind[] = ['title', 'commentBody'];

export const cases: ReplayCase[] = [
  ...kinds.flatMap((kind) =>
    outcomes.map((outcome): ReplayCase => ({
      kind,
      limited: 'every request',
      ...outcome,
    })),
  ),
  ...outcomes.map((outcome): ReplayCase => ({
    kind: 'title',
    limited: 'writes only',
    ...outcome,
    ...(outcome.seen ? {} : { writes: 0, records: 1 }),
  })),
];

export const fakeGitHub = () => {
  const github = {
    limited: true,
    limitedReads: true,
    live: 'press value',
    writes: new Array<string>(),
    records: new Array<string>(),
    requests: new Array<string>(),
    answer: async (request: Request): Promise<Response> => {
      const { pathname } = new URL(request.url);
      const text = await request.text();
      github.requests.push(
        `${request.method} ${pathname} ${text.slice(0, 80)}`,
      );
      const isRead = request.method === 'GET' || pathname === '/graphql';
      if (github.limited && (github.limitedReads || !isRead)) {
        return new Response(
          JSON.stringify({ message: 'API rate limit exceeded' }),
          {
            status: 403,
            headers: {
              'content-type': 'application/json',
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 1),
            },
          },
        );
      }
      const createdAt = '2026-12-30T00:00:00Z';
      if (request.method === 'PATCH') {
        github.writes.push(pathname);
        return new Response(
          JSON.stringify({ id: 7, issue_url: issueUrl, body: 'desired value' }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      if (request.method === 'POST' && pathname.endsWith('/comments')) {
        github.records.push(text);
        return new Response(
          JSON.stringify({
            id: 8,
            user: { login: 'example' },
            body: 'record',
            created_at: createdAt,
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      const comment = {
        databaseId: 7,
        id: 7,
        author: { login: 'example' },
        user: { login: 'example' },
        body: github.live,
        createdAt,
        created_at: createdAt,
      };
      if (pathname.endsWith('/comments')) {
        return new Response(JSON.stringify([comment]), {
          headers: { 'content-type': 'application/json' },
        });
      }
      const issue = {
        number: 42,
        title: github.live,
        state: 'OPEN',
        url: issueUrl,
        html_url: issueUrl,
        body: 'body',
        createdAt,
        updatedAt: createdAt,
        author: { login: 'example' },
        labels: { nodes: [] },
        assignees: { nodes: [] },
        repository: { nameWithOwner: 'example/repository', isArchived: false },
        projectItems: { nodes: [] },
        closingIssuesReferences: { nodes: [] },
        comments: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [comment],
        },
      };
      if (pathname === '/graphql') {
        return new Response(
          JSON.stringify({
            data: { repository: { issue, pullRequest: null } },
          }),
          {
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      return new Response(JSON.stringify(issue), {
        headers: { 'content-type': 'application/json' },
      });
    },
  };
  return github;
};

export const queued = (directory: string): number =>
  ['pressed-operation-queue.json', 'rate-limit-write-queue.json']
    .map((name) => path.join(directory, name))
    .filter((file) => fs.existsSync(file))
    .reduce((count, file) => {
      const content: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      return count + (Array.isArray(content) ? content.length : 0);
    }, 0);

export const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export const createDirectory = (): string =>
  fs.mkdtempSync(path.join(os.tmpdir(), 'console-replay-'));

export const writeConfig = (directory: string): string => {
  const projectUrl = 'https://github.com/orgs/example/projects/1';
  const configFilePath = path.join(directory, 'console.yml');
  fs.writeFileSync(
    configFilePath,
    `projectUrl: ${projectUrl}\nprojectName: example\nconsoleAccessToken: ${consoleToken}\nconsoleDataOutputDir: ${directory}\nconsoleProjects:\n  example: ${projectUrl}\n`,
  );
  return configFilePath;
};

export const setEnvironment = (
  originalEnv: NodeJS.ProcessEnv,
  directory: string,
) => {
  process.env = {
    ...originalEnv,
    GH_TOKEN: 'github-token',
    XDG_CACHE_HOME: path.join(directory, 'cache'),
  };
};

export { fs };
