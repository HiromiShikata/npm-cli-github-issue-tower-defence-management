import type { InboundMessage } from '../../entities/inboundMessage/InboundMessage';
import { distinctiveBodyTermsOf } from './inboundCandidateSearchTerms';

const chatMessage = (body: string, subject = ''): InboundMessage => ({
  messageId: 'm1',
  channel: 'chat',
  conversationId: 'dm/example',
  senderAddress: 'chat:1',
  senderDisplayName: null,
  sentAtIso: '2026-12-23T00:00:00Z',
  subject,
  body,
  labelIds: [],
  isSentByMailbox: false,
});

describe('distinctiveBodyTermsOf', () => {
  it.each([
    ['CamelCase product name', 'Project\nSurveyBridge', ['SurveyBridge']],
    ['labeled key name', 'Name\nsurveyprotokey', ['surveyprotokey']],
    [
      'labeled Japanese project name',
      'プロジェクト\nサーベイブリッジ',
      ['サーベイブリッジ'],
    ],
    ['short value is ignored', 'Name\nkaz', []],
    ['label and value on one line are ignored', 'Name Kazuki', []],
    [
      'all-caps generic words are ignored',
      'URGENT: PLEASE CONFIRM the INVOICE',
      [],
    ],
    ['multi-word value is ignored', 'Name\nKazuki Tanaka', []],
    ['brand value is ignored', 'Name\nGoogle Chat', []],
    ['brand CamelCase word is ignored', 'Tool GitHub and LinkedIn', []],
    ['plain Japanese text has no term', 'お世話になっております', []],
  ])('extracts terms for %s', (_label, body, expected) => {
    expect(distinctiveBodyTermsOf(chatMessage(body))).toEqual(expected);
  });

  it('returns nothing for a non-chat message', () => {
    expect(
      distinctiveBodyTermsOf({
        ...chatMessage('Project\nSurveyBridge'),
        channel: 'gmail',
      }),
    ).toEqual([]);
  });

  it('caps the number of terms at five', () => {
    const body = [
      'Alpha\nBetaBravo',
      'GammaDelta',
      'EpsilonZeta',
      'EtaTheta',
      'IotaKappa',
      'LambdaMu',
    ].join('\n');
    expect(distinctiveBodyTermsOf(chatMessage(body))).toHaveLength(5);
  });
});
