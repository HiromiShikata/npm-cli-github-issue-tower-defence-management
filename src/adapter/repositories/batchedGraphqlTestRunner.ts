import type { LocalCommandRunner } from '../../domain/usecases/adapter-interfaces/LocalCommandRunner';

type CommandResult = Awaited<ReturnType<LocalCommandRunner['runCommand']>>;

const queryArgumentOf = (args: string[]): string | null => {
  const argument = args.find((value) => value.startsWith('query='));
  return argument?.slice('query='.length) ?? null;
};

const issueNumbersOf = (query: string): number[] =>
  [...query.matchAll(/i\d+: repository\([^)]*\)\{issue\(number:(\d+)\)/g)].map(
    (match) => Number(match[1]),
  );

const ownerAndRepositoryOf = (query: string): [string, string] | null => {
  const match = query.match(/repository\(owner:"([^"]+)",name:"([^"]+)"\)/);
  return match === null ? null : [match[1], match[2]];
};

const commentsAfterOffsetOf = (query: string): number => {
  const cursor = query.match(/comments\(first:100,after:"comments-(\d+)"\)/);
  return cursor === null ? 0 : Number(cursor[1]);
};

const responseFor = (
  issueNumbers: number[],
  responses: Map<number, { comments?: unknown; userContentEdits?: unknown }>,
): CommandResult => ({
  stdout: JSON.stringify({
    data: Object.fromEntries(
      issueNumbers.map((issueNumber, index) => [
        `i${index}`,
        { issue: responses.get(issueNumber) ?? null },
      ]),
    ),
  }),
  stderr: '',
  exitCode: 0,
});

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null
    ? Reflect.get(value, key)
    : undefined;

export const withBatchedGraphqlFallback = (
  runner: LocalCommandRunner,
): LocalCommandRunner => ({
  spawnInteractive: (program, args) => runner.spawnInteractive(program, args),
  runCommand: async (program, args, options) => {
    const runOriginal = () =>
      options === undefined
        ? runner.runCommand(program, args)
        : runner.runCommand(program, args, options);
    const query = queryArgumentOf(args);
    if (program !== 'gh' || query === null) return runOriginal();
    const issueNumbers = issueNumbersOf(query);
    if (issueNumbers.length < 2) return runOriginal();
    const repository = ownerAndRepositoryOf(query);
    if (repository === null) return runOriginal();
    const [owner, repo] = repository;
    const responses = new Map<
      number,
      { comments?: unknown; userContentEdits?: unknown }
    >();
    for (const issueNumber of issueNumbers) {
      const response: {
        comments?: unknown;
        userContentEdits?: unknown;
      } = {};
      if (query.includes('comments(first:100')) {
        const comments = await runner.runCommand('gh', [
          'api',
          '--paginate',
          `repos/${owner}/${repo}/issues/${issueNumber}/comments`,
        ]);
        if (comments.exitCode !== 0) return comments;
        const parsedComments: unknown = JSON.parse(comments.stdout);
        if (!Array.isArray(parsedComments))
          throw new Error(
            'Expected the per-issue comments fake to return an array',
          );
        const commentsOffset = commentsAfterOffsetOf(query);
        const commentsPage = parsedComments.slice(
          commentsOffset,
          commentsOffset + 100,
        );
        response.comments = {
          totalCount: parsedComments.length,
          pageInfo: {
            hasNextPage:
              commentsOffset + commentsPage.length < parsedComments.length,
            endCursor:
              commentsOffset + commentsPage.length < parsedComments.length
                ? `comments-${commentsOffset + commentsPage.length}`
                : null,
          },
          nodes: commentsPage.map(
            (comment: { body: string; created_at: string }) => ({
              body: comment.body,
              createdAt: comment.created_at,
            }),
          ),
        };
      }
      if (
        query.includes('userContentEdits(last:1)') ||
        query.includes('userContentEdits(first:100)')
      ) {
        const edits = await runner.runCommand('gh', [
          'api',
          'graphql',
          '-F',
          `number=${issueNumber}`,
        ]);
        if (edits.exitCode !== 0) return edits;
        const parsed: unknown = JSON.parse(edits.stdout);
        response.userContentEdits =
          fieldOf(
            fieldOf(fieldOf(fieldOf(parsed, 'data'), 'repository'), 'issue'),
            'userContentEdits',
          ) ?? null;
      }
      responses.set(issueNumber, response);
    }
    return responseFor(issueNumbers, responses);
  },
});
