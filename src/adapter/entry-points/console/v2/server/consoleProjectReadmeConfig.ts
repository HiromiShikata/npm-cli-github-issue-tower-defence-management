import YAML from 'yaml';

export type ConsoleProjectReadmeConfig = {
  maximumPreparingIssuesCount?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const parseConsoleProjectReadmeConfig = (
  readme: string,
  projectUrl?: string,
): ConsoleProjectReadmeConfig => {
  const match =
    /<details>\s*<summary>config<\/summary>([\s\S]*?)<\/details>/i.exec(readme);
  if (!match || !match[1].trim()) return {};
  try {
    const parsed: unknown = YAML.parse(match[1].trim());
    if (!isRecord(parsed)) return {};
    const value = parsed.maximumPreparingIssuesCount;
    return typeof value === 'number'
      ? { maximumPreparingIssuesCount: value }
      : {};
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const projectUrlSuffix = projectUrl ? ` (project URL: ${projectUrl})` : '';
    throw new Error(
      `Failed to parse YAML from project README config section${projectUrlSuffix}: ${message}`,
      { cause: error },
    );
  }
};
