import { chatMessageEventToInboundMessage } from './inboundChatEvent';

const eventFor = (space: Record<string, unknown>) => ({
  ceType: 'google.workspace.chat.message.v1.created',
  data: {
    message: {
      name: 'spaces/EXAMPLE1/messages/M1',
      thread: { name: 'spaces/EXAMPLE1/threads/T1' },
      sender: { name: 'users/EXAMPLE1' },
      createTime: '2026-12-20T00:00:00Z',
      text: 'hello',
      space,
    },
  },
});

describe('chatMessageEventToInboundMessage space type classification', () => {
  it.each([
    {
      name: 'classifies DIRECT_MESSAGE as a direct-message space',
      space: { name: 'spaces/EXAMPLE1', spaceType: 'DIRECT_MESSAGE' },
      expected: true,
    },
    {
      name: 'does not classify SPACE as a direct-message space',
      space: { name: 'spaces/EXAMPLE1', spaceType: 'SPACE' },
      expected: false,
    },
    {
      name: 'keeps the legacy DM marker as a direct-message space',
      space: { name: 'spaces/EXAMPLE1', type: 'DM' },
      expected: true,
    },
    {
      name: 'does not classify a space without either marker as a direct-message space',
      space: { name: 'spaces/EXAMPLE1' },
      expected: false,
    },
  ])('$name', ({ space, expected }) => {
    const result = chatMessageEventToInboundMessage(
      eventFor(space),
      'users/EXAMPLE2',
    );
    expect(result?.directMessageSpaceName !== undefined).toBe(expected);
  });
});
