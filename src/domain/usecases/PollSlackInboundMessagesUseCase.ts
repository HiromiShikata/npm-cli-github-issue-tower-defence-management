import type { InboundSlackSourceRepository } from './adapter-interfaces/InboundSlackSourceRepository';
import type { InboundUserSlackSourceRepository } from './adapter-interfaces/InboundUserSlackSourceRepository';
import type { InboundSlackCursorRepository } from './adapter-interfaces/InboundSlackCursorRepository';
import {
  slackInboundMessageOf,
  type SlackPolledEntry,
  type SlackRawMessage,
} from '../services/inboundMessage/inboundSlackMessage';
import type { SlackCursorMap } from '../services/inboundMessage/inboundSlackCursor';

export const SLACK_MENTIONS_CURSOR_KEY = 'mentions';
export const SLACK_USER_AUTH_FAILURE_ID = 'user-token:auth.test';
export const SLACK_USER_DIRECT_LIST_FAILURE_ID =
  'user-token:conversations.list';
export const SLACK_USER_MENTION_SEARCH_FAILURE_ID =
  'user-token:search.messages';

export type SlackChannelFailure = { channelId: string; reason: string };

export type PollSlackInboundResult = {
  entries: SlackPolledEntry[];
  cursorEntries: SlackPolledEntry[];
  cursorsBefore: SlackCursorMap;
  initialCursors: SlackCursorMap;
  channelFailures: SlackChannelFailure[];
};

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export class PollSlackInboundMessagesUseCase {
  constructor(
    private readonly dependencies: {
      slackSource: InboundSlackSourceRepository;
      userSlackSource?: InboundUserSlackSourceRepository;
      cursorRepository: InboundSlackCursorRepository;
    },
  ) {}

  async execute(input: {
    nowIso: string;
    botUserId: string;
  }): Promise<PollSlackInboundResult> {
    const cursorsBefore = await this.dependencies.cursorRepository.read();
    const userSource = this.dependencies.userSlackSource;
    const baselineTs = String(Date.parse(input.nowIso) / 1000);
    const initialCursors: SlackCursorMap = {};
    const channelFailures: SlackChannelFailure[] = [];
    const historyEntries: SlackPolledEntry[] = [];
    // A missing mentions cursor starts at now, so search hits older than the
    // first poll are never backfilled, even when channel cursors already exist.
    if (
      cursorsBefore[SLACK_MENTIONS_CURSOR_KEY] === undefined &&
      userSource !== undefined
    )
      initialCursors[SLACK_MENTIONS_CURSOR_KEY] = baselineTs;

    const collectHistory = async (
      channelId: string,
      readHistory: (
        channelId: string,
        oldestTs: string,
      ) => Promise<SlackRawMessage[]>,
      selfUserId: string | null,
    ): Promise<void> => {
      const cursor = cursorsBefore[channelId];
      if (cursor === undefined) initialCursors[channelId] = baselineTs;
      const effectiveCursor = cursor ?? baselineTs;
      try {
        for (const raw of await readHistory(channelId, effectiveCursor)) {
          if (Number(raw.ts) <= Number(effectiveCursor)) continue;
          historyEntries.push({
            channelId,
            ts: raw.ts,
            message: slackInboundMessageOf({
              channelId,
              raw,
              botUserId: input.botUserId,
              ...(selfUserId === null ? {} : { selfUserId }),
            }),
          });
        }
      } catch (error) {
        channelFailures.push({ channelId, reason: reasonOf(error) });
      }
    };

    let selfUserId: string | null = null;
    if (userSource !== undefined) {
      try {
        selfUserId = await userSource.resolveUserId();
      } catch (error) {
        channelFailures.push({
          channelId: SLACK_USER_AUTH_FAILURE_ID,
          reason: reasonOf(error),
        });
      }
    }

    for (const channelId of await this.dependencies.slackSource.listMemberChannelIds())
      await collectHistory(
        channelId,
        (id, oldestTs) =>
          this.dependencies.slackSource.readChannelHistorySince(id, oldestTs),
        selfUserId,
      );

    const mentionEntries: SlackPolledEntry[] = [];
    const mentionOnlyEntries: SlackPolledEntry[] = [];
    if (userSource !== undefined && selfUserId !== null) {
      try {
        for (const channelId of await userSource.listDirectConversationIds())
          await collectHistory(
            channelId,
            (id, oldestTs) => userSource.readChannelHistorySince(id, oldestTs),
            selfUserId,
          );
      } catch (error) {
        channelFailures.push({
          channelId: SLACK_USER_DIRECT_LIST_FAILURE_ID,
          reason: reasonOf(error),
        });
      }
      const mentionsCursor =
        cursorsBefore[SLACK_MENTIONS_CURSOR_KEY] ??
        initialCursors[SLACK_MENTIONS_CURSOR_KEY] ??
        null;
      try {
        const historyKeys = new Set(
          historyEntries.map((entry) => `${entry.channelId}/${entry.ts}`),
        );
        for (const hit of await userSource.searchMentionsSince(
          selfUserId,
          mentionsCursor,
        )) {
          if (
            mentionsCursor !== null &&
            Number(hit.raw.ts) <= Number(mentionsCursor)
          )
            continue;
          const message = slackInboundMessageOf({
            channelId: hit.channelId,
            raw: hit.raw,
            botUserId: input.botUserId,
            selfUserId,
          });
          mentionEntries.push({
            channelId: SLACK_MENTIONS_CURSOR_KEY,
            ts: hit.raw.ts,
            message,
          });
          if (!historyKeys.has(`${hit.channelId}/${hit.raw.ts}`))
            mentionOnlyEntries.push({
              channelId: hit.channelId,
              ts: hit.raw.ts,
              message,
            });
        }
      } catch (error) {
        channelFailures.push({
          channelId: SLACK_USER_MENTION_SEARCH_FAILURE_ID,
          reason: reasonOf(error),
        });
      }
    }

    return {
      entries: [...historyEntries, ...mentionOnlyEntries],
      cursorEntries: [...historyEntries, ...mentionEntries],
      cursorsBefore,
      initialCursors,
      channelFailures,
    };
  }
}
