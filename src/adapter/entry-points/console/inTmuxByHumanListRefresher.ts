import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { InTmuxByHumanDataRemoveStaleUseCase } from '../../../domain/usecases/intmux/InTmuxByHumanDataRemoveStaleUseCase';
import type { InTmuxByHumanData } from '../../../domain/usecases/intmux/GenerateInTmuxByHumanDataUseCase';
import { fetchInTmuxByHumanLiveIssueStates } from '../../repositories/issue/GraphqlIssueLiveStateRepository';

type FetchLiveIssueStates = (
  issueUrls: readonly string[],
) => Promise<
  ReadonlyMap<
    string,
    import('../../../domain/usecases/intmux/InTmuxByHumanDataRemoveStaleUseCase').InTmuxByHumanLiveIssueState
  >
>;

type ListFile = { name: string; value: unknown };

const parseJson = (content: string): unknown => parse(content);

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

const urlsOf = (data: InTmuxByHumanData): string[] =>
  [
    ...data.v1.flatMap((group) => group.urls),
    ...data.v2.flatMap((group) => group.urls.map((entry) => entry.url)),
    ...(data.v3?.groups.flatMap((group) =>
      group.urls.map((entry) => entry.url),
    ) ?? []),
    ...(data.v4?.groups.flatMap((group) =>
      group.sessions.map((session) => session.name),
    ) ?? []),
  ].filter((url, index, urls) => urls.indexOf(url) === index);

const writeChangedFile = (
  filePath: string,
  value: unknown,
  staleIssueWasRemoved: boolean,
): void => {
  const content = `${JSON.stringify(value, null, 2)}${
    staleIssueWasRemoved && filePath.endsWith('.v2.json') ? '\n\n' : '\n'
  }`;
  if (fs.readFileSync(filePath, 'utf8') === content) return;
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, content);
  fs.renameSync(temporaryPath, filePath);
};

export const refreshInTmuxByHumanListFiles = async (input: {
  dataDir: string;
  pjcode: string;
  projectId: string;
  ghToken: string;
  fetchLiveIssueStates?: FetchLiveIssueStates;
}): Promise<{ removedIssueUrls: string[] }> => {
  const files: ListFile[] = fileNames(input.pjcode)
    .map((name) => ({ name, value: null }))
    .filter(({ name }) => fs.existsSync(path.join(input.dataDir, name)))
    .map(({ name }) => ({
      name,
      value: parseJson(fs.readFileSync(path.join(input.dataDir, name), 'utf8')),
    }));
  if (files.length === 0) return { removedIssueUrls: [] };
  const v1Value = valueOf(files, `${input.pjcode}.json`);
  const v2Value = valueOf(files, `${input.pjcode}.v2.json`);
  const v3Value = valueOf(files, `${input.pjcode}.v3.json`);
  const v4Value = valueOf(files, `${input.pjcode}.v4.json`);
  const data: InTmuxByHumanData = {
    v1: isV1(v1Value) ? v1Value : [],
    v2: isV2(v2Value) ? v2Value : [],
    v3: isV3(v3Value) ? v3Value : null,
    v4: isV4(v4Value) ? v4Value : null,
  };
  const issueUrls = urlsOf(data);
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
  const filteredUrls = new Set(urlsOf(filtered));
  const removedIssueUrls = issueUrls.filter((url) => !filteredUrls.has(url));
  const values: Record<string, unknown> = {
    [`${input.pjcode}.json`]: filtered.v1,
    [`${input.pjcode}.v2.json`]: filtered.v2,
    [`${input.pjcode}.v3.json`]: filtered.v3,
    [`${input.pjcode}.v4.json`]: filtered.v4,
  };
  for (const file of files) {
    writeChangedFile(
      path.join(input.dataDir, file.name),
      values[file.name],
      removedIssueUrls.length > 0,
    );
  }
  return { removedIssueUrls };
};

export const startInTmuxByHumanListRefresher = (input: {
  dataDir: string;
  bindings: ReadonlyArray<{
    pjcode: string;
    projectId: string;
    ghToken: () => string;
  }>;
  intervalMs: number;
  onError: (message: string) => void;
  fetchLiveIssueStates?: FetchLiveIssueStates;
}): { stop: () => void } => {
  const refresh = (): void => {
    for (const binding of input.bindings) {
      void refreshInTmuxByHumanListFiles({
        dataDir: input.dataDir,
        pjcode: binding.pjcode,
        projectId: binding.projectId,
        ghToken: binding.ghToken(),
        fetchLiveIssueStates: input.fetchLiveIssueStates,
      }).catch((error: unknown) => {
        input.onError(error instanceof Error ? error.message : String(error));
      });
    }
  };
  const timer = setInterval(refresh, input.intervalMs);
  return { stop: () => clearInterval(timer) };
};
