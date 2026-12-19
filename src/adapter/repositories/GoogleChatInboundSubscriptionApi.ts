import { needsRenewal } from '../../domain/services/inboundMessage/inboundRenewal';
import type { InboundChatSubscriptionApi } from '../../domain/usecases/adapter-interfaces/InboundChatSubscriptionApi';

type Subscription = {
  name?: string | null;
  state?: string | null;
  expireTime?: string | null;
  targetResource?: string | null;
  notificationEndpoint?: { pubsubTopic?: string | null } | null;
};
type Operation = {
  name?: string | null;
  done?: boolean | null;
  error?: { message?: string | null } | null;
  response?: { [key: string]: unknown } | null;
};
type WorkspaceEventsClient = {
  subscriptions: {
    create(input: {
      requestBody: {
        targetResource: string;
        eventTypes: string[];
        notificationEndpoint: { pubsubTopic: string };
        payloadOptions: { includeResource: boolean };
      };
    }): Promise<{ data: Operation }>;
    get(input: { name: string }): Promise<{ data: Subscription }>;
    list(input: {
      filter: string;
      pageSize: number;
      pageToken?: string;
    }): Promise<{
      data: {
        subscriptions?: Subscription[] | null;
        nextPageToken?: string | null;
      };
    }>;
    patch(input: {
      name: string;
      updateMask: string;
      requestBody: { ttl: string };
    }): Promise<{ data: Operation }>;
    reactivate(input: {
      name: string;
      requestBody: Record<string, never>;
    }): Promise<{ data: Operation }>;
  };
  operations: {
    get(input: { name: string }): Promise<{ data: Operation }>;
  };
};
const OPERATION_POLL_ATTEMPTS = 10;
const OPERATION_POLL_MILLISECONDS = 1000;
export class GoogleChatInboundSubscriptionApi implements InboundChatSubscriptionApi {
  constructor(
    private readonly client: WorkspaceEventsClient,
    _auth: unknown,
    private readonly sleep: (milliseconds: number) => Promise<void> = (
      milliseconds,
    ) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  ) {}
  async ensureSubscription(i: {
    existingName: string | null;
    expiresAtIso: string | null;
    nowIso: string;
    marginMinutes: number;
    targetResource: string;
    eventType: string;
    notificationTopicName: string;
  }): Promise<{ name: string; expireTimeIso: string }> {
    if (
      i.existingName &&
      typeof i.expiresAtIso === 'string' &&
      !needsRenewal({
        expiresAtIso: i.expiresAtIso,
        nowIso: i.nowIso,
        marginMinutes: i.marginMinutes,
      })
    ) {
      return { name: i.existingName, expireTimeIso: i.expiresAtIso };
    }
    const found =
      (i.existingName ? await this.getOrNull(i.existingName) : null) ??
      (await this.findMatching(i));
    if (found !== null && typeof found.name === 'string') {
      if (found.state === 'SUSPENDED')
        await this.finish(
          await this.client.subscriptions.reactivate({
            name: found.name,
            requestBody: {},
          }),
        );
      if (found.state === 'ACTIVE' || found.state === 'SUSPENDED') {
        await this.finish(
          await this.client.subscriptions.patch({
            name: found.name,
            updateMask: 'ttl',
            requestBody: { ttl: '0s' },
          }),
        );
        return this.read(found.name);
      }
    }
    const created = await this.finish(
      await this.client.subscriptions.create({
        requestBody: {
          targetResource: i.targetResource,
          eventTypes: [i.eventType],
          notificationEndpoint: { pubsubTopic: i.notificationTopicName },
          payloadOptions: { includeResource: true },
        },
      }),
    );
    const name = created.response?.name;
    if (typeof name !== 'string')
      throw new Error('Chat subscription creation did not return a name');
    return { ...(await this.read(name)), name };
  }
  private async getOrNull(name: string): Promise<Subscription | null> {
    try {
      return (await this.client.subscriptions.get({ name })).data;
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }
  private async findMatching(i: {
    eventType: string;
    targetResource: string;
    notificationTopicName: string;
  }): Promise<Subscription | null> {
    let pageToken: string | undefined;
    do {
      const r = await this.client.subscriptions.list({
        filter: `event_types:"${i.eventType}"`,
        pageSize: 100,
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      const match = (r.data.subscriptions ?? []).find(
        (s) =>
          s.targetResource === i.targetResource &&
          s.notificationEndpoint?.pubsubTopic === i.notificationTopicName &&
          (s.state === 'ACTIVE' || s.state === 'SUSPENDED'),
      );
      if (match) return match;
      pageToken = r.data.nextPageToken ?? undefined;
    } while (pageToken !== undefined);
    return null;
  }
  private async finish(started: { data: Operation }): Promise<Operation> {
    let operation = started.data;
    for (let attempt = 0; attempt < OPERATION_POLL_ATTEMPTS; attempt += 1) {
      if (operation.error)
        throw new Error(
          `Chat subscription operation failed: ${operation.error.message ?? 'unknown'}`,
        );
      if (operation.done === true || typeof operation.name !== 'string')
        return operation;
      await this.sleep(OPERATION_POLL_MILLISECONDS);
      operation = (await this.client.operations.get({ name: operation.name }))
        .data;
    }
    if (operation.error)
      throw new Error(
        `Chat subscription operation failed: ${operation.error.message ?? 'unknown'}`,
      );
    if (operation.done === true || typeof operation.name !== 'string')
      return operation;
    throw new Error('Chat subscription operation did not finish in time');
  }
  private async read(
    name: string,
  ): Promise<{ name: string; expireTimeIso: string }> {
    const s = (await this.client.subscriptions.get({ name })).data;
    if (typeof s.name !== 'string' || typeof s.expireTime !== 'string')
      throw new Error('invalid Chat subscription response');
    return { name: s.name, expireTimeIso: s.expireTime };
  }
}
const isNotFound = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'response' in error &&
  typeof error.response === 'object' &&
  error.response !== null &&
  'status' in error.response &&
  error.response.status === 404;
