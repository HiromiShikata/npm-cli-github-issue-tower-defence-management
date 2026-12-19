import type { InboundThreadAnswer } from '../../domain/entities/inboundMessage/InboundThreadAnswer';
import type { InboundThreadAnswerRepository } from '../../domain/usecases/adapter-interfaces/InboundThreadAnswerRepository';
import { mergeInboundThreadAnswers } from '../../domain/services/inboundMessage/inboundThreadAnswer';
import {
  readJsonFileOrNull,
  writeJsonFileAtomically,
} from './inboundStateJsonFile';
import { withInboundStateFileLock } from './inboundStateFileLock';

const isAnswersState = (
  value: unknown,
): value is { answers: InboundThreadAnswer[] } =>
  typeof value === 'object' &&
  value !== null &&
  'answers' in value &&
  Array.isArray(value.answers);

export class NodeFileInboundThreadAnswerRepository implements InboundThreadAnswerRepository {
  constructor(private readonly filePath: string) {}

  async readAnswers(): Promise<InboundThreadAnswer[]> {
    const value = await readJsonFileOrNull(this.filePath);
    if (value === null) return [];
    if (!isAnswersState(value))
      throw new Error(
        `inbound thread answer state has an unexpected shape: ${this.filePath}`,
      );
    return value.answers;
  }

  async recordAnswer(answer: InboundThreadAnswer): Promise<void> {
    await withInboundStateFileLock(this.filePath, async () => {
      await writeJsonFileAtomically(this.filePath, {
        answers: mergeInboundThreadAnswers(await this.readAnswers(), answer),
      });
    });
  }
}
