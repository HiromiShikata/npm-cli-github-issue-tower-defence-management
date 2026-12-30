import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

jest.mock(
  '../../../domain/usecases/storyGate/SpecificationTaskStartUseCase',
  () => ({
    SpecificationTaskStartUseCase: jest
      .fn()
      .mockImplementation(
        (repository: {
          updateProjectItemSingleSelectValue: (
            update: Record<string, unknown>,
          ) => Promise<void>;
        }) => ({
          run: jest.fn(async () => {
            await repository.updateProjectItemSingleSelectValue({
              issueUrl: 'https://github.com/example/repo/issues/1',
              itemId: 'item',
              projectId: 'project',
              fieldId: 'status-field',
              optionId: 'next',
              isStatusField: true,
            });
            return { outcome: 'STARTED' };
          }),
        }),
      ),
  }),
);

const realFetch = global.fetch;
beforeEach(() => {
  global.fetch = jest.fn((input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          data: {
            repository: {
              issueOrPullRequest: {
                state: 'OPEN',
                projectItems: {
                  nodes: [
                    {
                      id: 'item',
                      project: {
                        id: 'project',
                        upperStoryField: null,
                        lowerStoryField: null,
                        agentField: {
                          id: 'agent-field',
                          options: [{ id: 'agent', name: 'agent' }],
                        },
                        statusField: {
                          id: 'status-field',
                          options: [{ id: 'next', name: 'Awaiting Workspace' }],
                        },
                      },
                      upperStory: null,
                      lowerStory: null,
                      agent: { name: 'agent' },
                      status: { name: 'Next' },
                    },
                  ],
                },
              },
            },
          },
        }),
        { status: 200 },
      ),
    );
  });
});
afterAll(() => {
  global.fetch = realFetch;
});

describe('startSpecificationTask status-change notification', () => {
  it('executes the CLI command and reports the Status write', async () => {
    jest
      .spyOn(process, 'exit')
      .mockImplementation(jest.fn<never, Parameters<typeof process.exit>>());
    const requests: Array<{ body: string; token: string | undefined }> = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        const token = request.headers['x-pv-token'];
        requests.push({
          body,
          token: typeof token === 'string' ? token : undefined,
        });
        response.end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string')
      throw new Error('server address missing');
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'status-change-story-'),
    );
    const configFilePath = path.join(directory, 'config.yml');
    fs.writeFileSync(
      configFilePath,
      YAML.stringify({
        inTmuxConsoleBaseUrl: `http://127.0.0.1:${address.port}`,
        inTmuxConsoleToken: 'test-console-token',
      }),
    );
    process.env.GH_TOKEN = 'test-github-token';
    const { program } = await import('./index');
    try {
      await program.parseAsync([
        'node',
        'test',
        'startSpecificationTask',
        '--issueUrl',
        'https://github.com/example/repo/issues/1',
        '--specificationAgentName',
        'agent',
        '--configFilePath',
        configFilePath,
      ]);
      expect(requests).toEqual([
        {
          body: '{"urls":["https://github.com/example/repo/issues/1"]}',
          token: 'test-console-token',
        },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
