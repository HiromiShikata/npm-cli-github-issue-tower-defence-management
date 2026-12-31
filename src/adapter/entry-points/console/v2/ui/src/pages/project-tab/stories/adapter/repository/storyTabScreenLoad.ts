import type { Project } from '../../../../../domain/Project';
import type { ProjectItem } from '../../../../../domain/ProjectItem';
import type { Story } from '../../../../../domain/Story';
import type { Clock } from '../../../../../usecase/adapter-interface/clock';
import type { LocalStoreRepositories } from '../../../../../usecase/adapter-interface/localStoreRepositories';
import { screenSnapshotRead } from '../../../../../usecase/screenSnapshotRead';
import { screenSnapshotReload } from '../../../../../usecase/screenSnapshotReload';

export type StoryTabScreenLoadResult =
  | {
      kind: 'loaded';
      project: Project;
      stories: Story[];
      items: ProjectItem[];
    }
  | { kind: 'failed'; message: string };

export const storyTabScreenLoad = async ({
  localStore,
  clock,
  pjcode,
  screenUrl,
}: {
  localStore: LocalStoreRepositories;
  clock: Clock;
  pjcode: string;
  screenUrl: string;
}): Promise<StoryTabScreenLoadResult> => {
  const pinned = await screenSnapshotRead({ localStore })(screenUrl);
  if (pinned.kind === 'pinned') {
    return {
      kind: 'loaded',
      project: pinned.screen.project,
      stories: pinned.screen.stories,
      items: pinned.screen.items,
    };
  }
  const reloaded = await screenSnapshotReload({ localStore, clock })({
    pjcode,
    screenUrl,
  });
  if (reloaded.kind === 'reloaded') {
    return {
      kind: 'loaded',
      project: reloaded.screen.project,
      stories: reloaded.screen.stories,
      items: reloaded.screen.items,
    };
  }
  return {
    kind: 'failed',
    message: `Project ${reloaded.pjcode} is not cached locally`,
  };
};
