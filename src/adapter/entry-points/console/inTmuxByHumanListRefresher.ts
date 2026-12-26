import fs from 'node:fs';
import path from 'node:path';
import {
  InTmuxByHumanDataRemoveStaleUseCase,
  InTmuxByHumanLiveIssueState,
  inTmuxByHumanDataUrlsOf,
} from '../../../domain/usecases/intmux/InTmuxByHumanDataRemoveStaleUseCase';
import type { InTmuxByHumanData } from '../../../domain/usecases/intmux/GenerateInTmuxByHumanDataUseCase';
import { fetchInTmuxByHumanLiveIssueStates } from '../../repositories/issue/GraphqlIssueLiveStateRepository';

type FetchLiveIssueStates = (
  issueUrls: readonly string[],
) => Promise<ReadonlyMap<string, InTmuxByHumanLiveIssueState | null>>;

export type InTmuxListRefresherBinding = {
  pjcode: string;
  projectId: string;
  ghToken: () => string;
};

type ListFile = { name: string; content: string; value: unknown };

const parseJson = (filePath: string, content: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed;
  } catch (error: unknown) {
    throw new Error(
      `Failed to parse JSON list file ${filePath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
};

const valueOf = (files: ListFile[], name: string): unknown =>
  files.find((file) => file.name === name)?.value ?? null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isV1 = (value: unknown): value is InTmuxByHumanData['v1'] =>
  Array.isArray(value) &&
  value.every(
    (group) =>
      isRecord(group) &&
      typeof group.story === 'string' &&
      Array.isArray(group.urls) &&
      group.urls.every((url) => typeof url === 'string'),
  );

const isV2 = (value: unknown): value is InTmuxByHumanData['v2'] =>
  Array.isArray(value) &&
  value.every(
    (group) =>
      isRecord(group) &&
      typeof group.story === 'string' &&
      Array.isArray(group.urls) &&
      group.urls.every(
        (entry) =>
          isRecord(entry) &&
          typeof entry.url === 'string' &&
          typeof entry.title === 'string',
      ),
  );

const isV3 = (value: unknown): value is NonNullable<InTmuxByHumanData['v3']> =>
  isRecord(value) &&
  value.version === 3 &&
  typeof value.overviewUrl === 'string' &&
  typeof value.tdpmConsoleUrl === 'string' &&
  isV2(value.groups);

const isV4 = (value: unknown): value is NonNullable<InTmuxByHumanData['v4']> =>
  isRecord(value) &&
  value.version === 4 &&
  typeof value.overviewUrl === 'string' &&
  typeof value.tdpmConsoleUrl === 'string' &&
  typeof value.newIssueUrl === 'string' &&
  Array.isArray(value.groups) &&
  value.groups.every(
    (group) =>
      isRecord(group) &&
      typeof group.story === 'string' &&
      Array.isArray(group.sessions) &&
      group.sessions.every(
        (session) =>
          isRecord(session) &&
          typeof session.name === 'string' &&
          typeof session.description === 'string',
      ),
  );

const fileNames = (pjcode: string): string[] => [
  `${pjcode}.json`,
  `${pjcode}.v2.json`,
  `${pjcode}.v3.json`,
  `${pjcode}.v4.json`,
];

const writeChangedFile = (filePath: string, value: unknown): void => {
  const content = `${JSON.stringify(value, null, 2)}\n`;
  if (fs.readFileSync(filePath, 'utf8') === content) return;
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, content);
  fs.renameSync(temporaryPath, filePath);
};

export const createInTmuxListRefresherBindingsResolver = (input: {
  pjcodeToProjectUrl: Readonly<Record<string, string>>;
  resolveProject: (
    pjcode: string,
  ) => Promise<{ project: { id: string } } | null>;
  resolveGithubTokenByProjectUrl: (projectUrl: string) => string;
  onError: (message: string) => void;
}) => {
  const bindingByPjcode = new Map<string, InTmuxListRefresherBinding>();
  return async (): Promise<ReadonlyArray<InTmuxListRefresherBinding>> => {
    const bindings = await Promise.all(
      Object.entries(input.pjcodeToProjectUrl).map(
        async ([pjcode, projectUrl]) => {
          const cachedBinding = bindingByPjcode.get(pjcode);
          if (cachedBinding !== undefined) return cachedBinding;
          try {
            const binding = await input.resolveProject(pjcode);
            if (binding === null) return null;
            const resolvedBinding: InTmuxListRefresherBinding = {
              pjcode,
              projectId: binding.project.id,
              ghToken: () => input.resolveGithubTokenByProjectUrl(projectUrl),
            };
            bindingByPjcode.set(pjcode, resolvedBinding);
            return resolvedBinding;
          } catch (error: unknown) {
            input.onError(
              `Failed to resolve console project ${pjcode}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            return null;
          }
        },
      ),
    );
    return bindings.filter(
      (binding): binding is InTmuxListRefresherBinding => binding !== null,
    );
  };
};

export const refreshInTmuxByHumanListFiles = async (input: {
  dataDir: string;
  pjcode: string;
  projectId: string;
  ghToken: string;
  fetchLiveIssueStates?: FetchLiveIssueStates;
}): Promise<{ removedIssueUrls: string[] }> => {
  const files: ListFile[] = fileNames(input.pjcode)
    .map((name) => ({ name, content: '', value: null }))
    .filter(({ name }) => fs.existsSync(path.join(input.dataDir, name)))
    .map(({ name }) => {
      const content = fs.readFileSync(path.join(input.dataDir, name), 'utf8');
      return {
        name,
        content,
        value: parseJson(path.join(input.dataDir, name), content),
      };
    });
  if (files.length === 0) return { removedIssueUrls: [] };
  const v1Value = valueOf(files, `${input.pjcode}.json`);
  const v2Value = valueOf(files, `${input.pjcode}.v2.json`);
  const v3Value = valueOf(files, `${input.pjcode}.v3.json`);
  const v4Value = valueOf(files, `${input.pjcode}.v4.json`);
  const listFileGuards: Record<string, (value: unknown) => boolean> = {
    [`${input.pjcode}.json`]: isV1,
    [`${input.pjcode}.v2.json`]: isV2,
    [`${input.pjcode}.v3.json`]: isV3,
    [`${input.pjcode}.v4.json`]: isV4,
  };
  for (const file of files) {
    if (!listFileGuards[file.name](file.value)) {
      throw new Error(
        `Invalid in-tmux-by-human list file ${path.join(input.dataDir, file.name)}`,
      );
    }
  }
  const data: InTmuxByHumanData = {
    v1: isV1(v1Value) ? v1Value : [],
    v2: isV2(v2Value) ? v2Value : [],
    v3: isV3(v3Value) ? v3Value : null,
    v4: isV4(v4Value) ? v4Value : null,
  };
  const issueUrls = inTmuxByHumanDataUrlsOf(data);
  const fetchLiveIssueStates =
    input.fetchLiveIssueStates ??
    ((urls: readonly string[]) =>
      fetchInTmuxByHumanLiveIssueStates({
        ghToken: input.ghToken,
        issueUrls: urls,
        projectId: input.projectId,
      }));
  const liveIssueStates = await fetchLiveIssueStates(issueUrls);
  const filtered = new InTmuxByHumanDataRemoveStaleUseCase().run({
    data,
    liveIssueStates,
  });
  const filteredUrls = new Set(inTmuxByHumanDataUrlsOf(filtered));
  const removedIssueUrls = issueUrls.filter((url) => !filteredUrls.has(url));
  const values: Record<string, unknown> = {
    [`${input.pjcode}.json`]: filtered.v1,
    [`${input.pjcode}.v2.json`]: filtered.v2,
    [`${input.pjcode}.v3.json`]: filtered.v3,
    [`${input.pjcode}.v4.json`]: filtered.v4,
  };
  for (const file of files) {
    const filePath = path.join(input.dataDir, file.name);
    if (fs.readFileSync(filePath, 'utf8') !== file.content) continue;
    writeChangedFile(filePath, values[file.name]);
  }
  return { removedIssueUrls };
};

export const startInTmuxByHumanListRefresher = (input: {
  dataDir: string;
  resolveBindings: () => Promise<ReadonlyArray<InTmuxListRefresherBinding>>;
  intervalMs: number;
  onError: (message: string) => void;
  fetchLiveIssueStates?: FetchLiveIssueStates;
}): { stop: () => void } => {
  const refresh = (): void => {
    void Promise.resolve()
      .then(input.resolveBindings)
      .then((bindings) =>
        Promise.all(
          bindings.map((binding) =>
            Promise.resolve()
              .then(() =>
                refreshInTmuxByHumanListFiles({
                  dataDir: input.dataDir,
                  pjcode: binding.pjcode,
                  projectId: binding.projectId,
                  ghToken: binding.ghToken(),
                  fetchLiveIssueStates: input.fetchLiveIssueStates,
                }),
              )
              .catch((error: unknown) => {
                input.onError(
                  error instanceof Error ? error.message : String(error),
                );
              }),
          ),
        ),
      )
      .catch((error: unknown) => {
        input.onError(error instanceof Error ? error.message : String(error));
      });
  };
  const timer = setInterval(refresh, input.intervalMs);
  return { stop: () => clearInterval(timer) };
};
