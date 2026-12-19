import {
  parseInboundInterimReplyDueCommentTemplate,
  parseInboundInterimReplyLive,
  parseInboundOwnerReplyBodyNote,
} from './inboundOptionalTextConfigParse';

describe('parseInboundOwnerReplyBodyNote', () => {
  it.each([
    ['an absent section', {}, null],
    ['an absent key', { ownerReplyTask: {} }, null],
    [
      'a configured note',
      { ownerReplyTask: { bodyNote: 'Reply note.' } },
      'Reply note.',
    ],
    ['a blank note', { ownerReplyTask: { bodyNote: '  ' } }, 'throw'],
    ['a non-string note', { ownerReplyTask: { bodyNote: 3 } }, 'throw'],
  ])('reads %s', (_label, section, expected) => {
    if (expected === 'throw') {
      expect(() => parseInboundOwnerReplyBodyNote(section)).toThrow('bodyNote');
      return;
    }
    expect(parseInboundOwnerReplyBodyNote(section)).toBe(expected);
  });
});

describe('parseInboundInterimReplyDueCommentTemplate', () => {
  it.each([
    ['an absent section', {}, null],
    [
      'a template with the placeholder',
      { interimReply: { dueCommentTemplate: 'Due {dueAtIso}.' } },
      'Due {dueAtIso}.',
    ],
    [
      'a template without the placeholder',
      { interimReply: { dueCommentTemplate: 'Due.' } },
      'throw',
    ],
    ['a blank template', { interimReply: { dueCommentTemplate: '' } }, 'throw'],
  ])('reads %s', (_label, section, expected) => {
    if (expected === 'throw') {
      expect(() => parseInboundInterimReplyDueCommentTemplate(section)).toThrow(
        'dueCommentTemplate',
      );
      return;
    }
    expect(parseInboundInterimReplyDueCommentTemplate(section)).toBe(expected);
  });
});

describe('parseInboundInterimReplyLive', () => {
  it.each([
    ['an absent section', {}, false],
    ['an absent key', { interimReply: {} }, false],
    ['live set to false', { interimReply: { live: false } }, false],
    ['live set to true', { interimReply: { live: true } }, true],
    ['a non-boolean live value', { interimReply: { live: 'yes' } }, 'throw'],
  ])('reads %s', (_label, section, expected) => {
    if (expected === 'throw') {
      expect(() => parseInboundInterimReplyLive(section)).toThrow('live');
      return;
    }
    expect(parseInboundInterimReplyLive(section)).toBe(expected);
  });
});
