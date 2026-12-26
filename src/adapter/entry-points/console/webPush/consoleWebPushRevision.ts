export type ConsoleWebPushRevisionReader = {
  readLists: (
    dataDirectory: string,
    projectCode: string,
    since: number | null,
  ) => { kind: string; body?: unknown };
};

export const readConsoleWebPushCurrentRevision = (input: {
  reader: ConsoleWebPushRevisionReader;
  dataDirectory: string;
  projectCodes: readonly string[];
}): number => {
  let currentRevision = 0;
  for (const projectCode of input.projectCodes) {
    const result = input.reader.readLists(
      input.dataDirectory,
      projectCode,
      null,
    );
    if (
      result.kind === 'ok' &&
      typeof result.body === 'object' &&
      result.body !== null &&
      'revision' in result.body &&
      typeof result.body.revision === 'number'
    ) {
      currentRevision = Math.max(currentRevision, result.body.revision);
    }
  }
  return currentRevision;
};
