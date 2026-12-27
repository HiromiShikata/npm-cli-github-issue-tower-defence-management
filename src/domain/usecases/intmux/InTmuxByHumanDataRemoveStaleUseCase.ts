import {
  InTmuxByHumanData,
  InTmuxByHumanGroupV1,
  InTmuxByHumanGroupV2,
  InTmuxByHumanV3,
  InTmuxByHumanV4,
} from './GenerateInTmuxByHumanDataUseCase';

export type InTmuxByHumanLiveIssueState = {
  url: string;
  isClosed: boolean;
  statusName: string | null;
};

export const inTmuxByHumanDataUrlsOf = (data: InTmuxByHumanData): string[] =>
  [
    ...data.v1.flatMap((group) => group.urls),
    ...data.v2.flatMap((group) => group.urls.map((entry) => entry.url)),
    ...(data.v3?.groups.flatMap((group) =>
      group.urls.map((entry) => entry.url),
    ) ?? []),
    ...(data.v4?.groups.flatMap((group) =>
      group.sessions.map((session) => session.name),
    ) ?? []),
  ].filter((url, index, allUrls) => allUrls.indexOf(url) === index);

export class InTmuxByHumanDataRemoveStaleUseCase {
  run = (input: {
    data: InTmuxByHumanData;
    liveIssueStates: ReadonlyMap<string, InTmuxByHumanLiveIssueState | null>;
  }): InTmuxByHumanData => {
    const urls = inTmuxByHumanDataUrlsOf(input.data);
    for (const url of urls) {
      if (!input.liveIssueStates.has(url)) {
        throw new Error(`Missing live issue state for ${url}`);
      }
    }
    const isKept = (url: string): boolean => {
      const state = input.liveIssueStates.get(url);
      return (
        state === null ||
        (state !== undefined &&
          !state.isClosed &&
          state.statusName === 'In Tmux by human')
      );
    };
    return {
      v1: this.filterV1(input.data.v1, isKept),
      v2: this.filterV2(input.data.v2, isKept),
      v3: input.data.v3 ? this.filterV3(input.data.v3, isKept) : null,
      v4: input.data.v4 ? this.filterV4(input.data.v4, isKept) : null,
    };
  };

  private filterV1 = (
    groups: InTmuxByHumanGroupV1[],
    isKept: (url: string) => boolean,
  ): InTmuxByHumanGroupV1[] =>
    groups
      .map((group) => ({ ...group, urls: group.urls.filter(isKept) }))
      .filter((group) => group.urls.length > 0);

  private filterV2 = (
    groups: InTmuxByHumanGroupV2[],
    isKept: (url: string) => boolean,
  ): InTmuxByHumanGroupV2[] =>
    groups
      .map((group) => ({
        ...group,
        urls: group.urls.filter((entry) => isKept(entry.url)),
      }))
      .filter((group) => group.urls.length > 0);

  private filterV3 = (
    data: InTmuxByHumanV3,
    isKept: (url: string) => boolean,
  ): InTmuxByHumanV3 => ({
    ...data,
    groups: this.filterV2(data.groups, isKept),
  });

  private filterV4 = (
    data: InTmuxByHumanV4,
    isKept: (url: string) => boolean,
  ): InTmuxByHumanV4 => ({
    ...data,
    groups: data.groups
      .map((group) => ({
        ...group,
        sessions: group.sessions.filter((session) => isKept(session.name)),
      }))
      .filter((group) => group.sessions.length > 0),
  });
}
