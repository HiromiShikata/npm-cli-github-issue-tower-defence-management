import type { InboundThreadAnswer } from '../../domain/entities/inboundMessage/InboundThreadAnswer';
import type { InboundThreadAnswerRepository } from '../../domain/usecases/adapter-interfaces/InboundThreadAnswerRepository';

export class NodeFileInboundThreadAnswerRepository implements InboundThreadAnswerRepository {
  constructor(private readonly filePath: string) {}

  async readAnswers(): Promise<InboundThreadAnswer[]> {
    throw new Error('not implemented');
  }

  async recordAnswer(answer: InboundThreadAnswer): Promise<void> {
    throw new Error('not implemented');
  }
}
