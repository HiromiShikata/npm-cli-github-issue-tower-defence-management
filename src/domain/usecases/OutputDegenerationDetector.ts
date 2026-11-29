import type { CrossTurnDegeneration } from '../entities/OutputDegeneration';

export const OUTPUT_DEGENERATION_REPEAT_THRESHOLD = 5;
export const OUTPUT_DEGENERATION_DOMINATION_FRACTION = 0.8;
export const OUTPUT_DEGENERATION_MAX_TOKEN_LENGTH = 32;
export const OUTPUT_DEGENERATION_ABSOLUTE_RUN_THRESHOLD = 15;
export const OUTPUT_DEGENERATION_REP4_THRESHOLD = 0.3;
export const OUTPUT_DEGENERATION_REP4_MIN_TOKENS = 40;
export const OUTPUT_DEGENERATION_CROSS_TURN_WINDOW = 10;
export const OUTPUT_DEGENERATION_CROSS_TURN_MIN_TURNS = 4;

export type ShortTokenRun = {
  token: string | null;
  run: number;
  total: number;
};

const LIST_ITEM_LINE_PATTERN = /^\s*(?:[-*+]\s|\d+[.)]\s)/;
const TRAILING_ALPHA_TOKEN_PATTERN = /^[A-Za-z]+$/;

const splitTokens = (text: string): string[] =>
  text.split(/\s+/).filter((token) => token.length > 0);

const splitLines = (text: string): string[] => text.split(/\r\n|\r|\n/);

export class OutputDegenerationDetector {
  constructor(
    private readonly repeatThreshold: number = OUTPUT_DEGENERATION_REPEAT_THRESHOLD,
    private readonly dominationFraction: number = OUTPUT_DEGENERATION_DOMINATION_FRACTION,
    private readonly maxTokenLength: number = OUTPUT_DEGENERATION_MAX_TOKEN_LENGTH,
    private readonly absoluteRunThreshold: number = OUTPUT_DEGENERATION_ABSOLUTE_RUN_THRESHOLD,
    private readonly rep4Threshold: number = OUTPUT_DEGENERATION_REP4_THRESHOLD,
    private readonly rep4MinTokens: number = OUTPUT_DEGENERATION_REP4_MIN_TOKENS,
    private readonly crossTurnWindow: number = OUTPUT_DEGENERATION_CROSS_TURN_WINDOW,
    private readonly crossTurnMinTurns: number = OUTPUT_DEGENERATION_CROSS_TURN_MIN_TURNS,
  ) {}

  maxConsecutiveShortTokenRun = (text: string): ShortTokenRun => {
    let bestToken: string | null = null;
    let bestRun = 0;
    let totalTokens = 0;
    let currentToken: string | null = null;
    let currentRun = 0;
    for (const token of splitTokens(text)) {
      totalTokens += 1;
      if (token.length > this.maxTokenLength) {
        currentToken = null;
        currentRun = 0;
        continue;
      }
      if (token === currentToken) {
        currentRun += 1;
      } else {
        currentToken = token;
        currentRun = 1;
      }
      if (currentRun > bestRun) {
        bestRun = currentRun;
        bestToken = currentToken;
      }
    }
    return { token: bestToken, run: bestRun, total: totalTokens };
  };

  isIntraTurnDegeneration = (text: string): boolean => {
    const { run, total } = this.maxConsecutiveShortTokenRun(text);
    if (total === 0) {
      return false;
    }
    if (run >= this.repeatThreshold && run >= this.dominationFraction * total) {
      return true;
    }
    const filtered = this.stripRepetitionExemptSpans(text);
    const filteredRun = this.maxConsecutiveShortTokenRun(filtered);
    if (filteredRun.run >= this.absoluteRunThreshold) {
      return true;
    }
    if (
      filteredRun.total >= this.rep4MinTokens &&
      this.duplicateNgramFraction(filtered, 4) >= this.rep4Threshold
    ) {
      return true;
    }
    return false;
  };

  detectCrossTurnDegeneration = (
    texts: string[],
  ): CrossTurnDegeneration | null => {
    const counts = new Map<string, number>();
    for (const text of texts.slice(0, this.crossTurnWindow)) {
      const token = this.trailingSpuriousToken(text);
      if (token === null) {
        continue;
      }
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    let bestToken: string | null = null;
    let bestCount = 0;
    for (const [token, count] of counts) {
      if (count > bestCount) {
        bestCount = count;
        bestToken = token;
      }
    }
    if (bestToken !== null && bestCount >= this.crossTurnMinTurns) {
      return { token: bestToken, turnCount: bestCount };
    }
    return null;
  };

  private stripRepetitionExemptSpans = (text: string): string => {
    const keptLines: string[] = [];
    let inFence = false;
    for (const line of splitLines(text)) {
      const stripped = line.trim();
      if (stripped.startsWith('```') || stripped.startsWith('~~~')) {
        inFence = !inFence;
        continue;
      }
      if (inFence) {
        continue;
      }
      if (line.includes('|')) {
        continue;
      }
      if (LIST_ITEM_LINE_PATTERN.test(line)) {
        continue;
      }
      keptLines.push(line);
    }
    return keptLines.join('\n');
  };

  private duplicateNgramFraction = (text: string, n: number): number => {
    const tokens = splitTokens(text).filter(
      (token) => token.length <= this.maxTokenLength,
    );
    if (tokens.length < n + 1) {
      return 0;
    }
    const ngrams: string[] = [];
    for (let index = 0; index <= tokens.length - n; index += 1) {
      ngrams.push(tokens.slice(index, index + n).join('\u0000'));
    }
    const total = ngrams.length;
    if (total < 2) {
      return 0;
    }
    const unique = new Set(ngrams).size;
    return 1 - unique / total;
  };

  private trailingSpuriousToken = (text: string): string | null => {
    const stripped = text.replace(/\s+$/, '');
    if (stripped.length === 0) {
      return null;
    }
    const lines = splitLines(stripped);
    const lastLine = lines[lines.length - 1].trim();
    if (lastLine.length === 0 || lastLine.length > this.maxTokenLength) {
      return null;
    }
    if (!TRAILING_ALPHA_TOKEN_PATTERN.test(lastLine)) {
      return null;
    }
    return lastLine;
  };
}
