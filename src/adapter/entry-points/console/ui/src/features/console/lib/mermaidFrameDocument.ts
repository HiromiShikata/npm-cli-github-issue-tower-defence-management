export type MermaidFrameFetch = (url: string) => Promise<{
  ok: boolean;
  status: number;
  text: () => Promise<string>;
}>;

const SCRIPT_WITH_SOURCE_PATTERN =
  /<script\b[^>]*?\ssrc="([^"]+)"[^>]*><\/script>/gi;
const SCRIPT_END_TAG_PATTERN = /<\/script/i;

export const listMermaidFrameScriptSources = (html: string): string[] =>
  Array.from(html.matchAll(SCRIPT_WITH_SOURCE_PATTERN), (match) => match[1]);

export const inlineMermaidFrameScripts = (
  html: string,
  scriptTextBySource: ReadonlyMap<string, string>,
): string =>
  html.replace(SCRIPT_WITH_SOURCE_PATTERN, (tag: string, source: string) => {
    const scriptText = scriptTextBySource.get(source);
    if (scriptText === undefined) {
      return tag;
    }
    if (SCRIPT_END_TAG_PATTERN.test(scriptText)) {
      throw new Error(`Script ${source} contains a closing script tag`);
    }
    return `<script>${scriptText}</script>`;
  });

const fetchText = async (
  url: string,
  fetchResource: MermaidFrameFetch,
): Promise<string> => {
  const response = await fetchResource(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  return response.text();
};

export const loadMermaidFrameDocument = async (
  frameSource: string,
  fetchResource: MermaidFrameFetch,
): Promise<string> => {
  const html = await fetchText(frameSource, fetchResource);
  const sources = listMermaidFrameScriptSources(html);
  const scriptTexts = await Promise.all(
    sources.map((source) => fetchText(source, fetchResource)),
  );
  return inlineMermaidFrameScripts(
    html,
    new Map(sources.map((source, index) => [source, scriptTexts[index]])),
  );
};
