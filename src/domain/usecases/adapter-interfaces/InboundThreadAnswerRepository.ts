import type { InboundThreadAnswer } from '../../entities/inboundMessage/InboundThreadAnswer';

export interface InboundThreadAnswerRepository {
  readAnswers(): Promise<InboundThreadAnswer[]>;
  recordAnswer(answer: InboundThreadAnswer): Promise<void>;
}
