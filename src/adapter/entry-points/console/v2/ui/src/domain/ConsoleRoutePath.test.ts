import { describe, expect, it } from 'vitest';
import {
  buildV1ProjectTabPath,
  buildV2ProjectItemDetailPath,
  buildV2ProjectSettingsPath,
  buildV2ProjectTabPath,
} from './ConsoleRoutePath';
import type { ProjectTabName } from './ProjectTab';

describe('ConsoleRoutePath', () => {
  it('builds the versioned project paths from project codes and tab names', () => {
    const cases: Array<{
      pjcode: string;
      tabName: ProjectTabName;
      v1: string;
      v2: string;
    }> = [
      {
        pjcode: 'acme',
        tabName: 'AwaitingOwner',
        v1: '/projects/acme/prs',
        v2: '/v2/projects/acme/prs',
      },
      {
        pjcode: 'umino-test',
        tabName: 'Queued',
        v1: '/projects/umino-test/queued',
        v2: '/v2/projects/umino-test/queued',
      },
    ];

    for (const testCase of cases) {
      expect(buildV1ProjectTabPath(testCase)).toBe(testCase.v1);
      expect(buildV2ProjectTabPath(testCase)).toBe(testCase.v2);
    }
  });

  it('encodes a project item identifier and builds project settings paths', () => {
    const cases = [
      {
        detail: buildV2ProjectItemDetailPath({
          pjcode: 'acme',
          projectItemId: 'a/b',
        }),
        settings: buildV2ProjectSettingsPath({ pjcode: 'acme' }),
        expectedDetail: '/v2/projects/acme/items/a%2Fb',
        expectedSettings: '/v2/projects/acme/settings',
      },
      {
        detail: buildV2ProjectItemDetailPath({
          pjcode: 'umino-test',
          projectItemId: 'item-1',
        }),
        settings: buildV2ProjectSettingsPath({ pjcode: 'umino-test' }),
        expectedDetail: '/v2/projects/umino-test/items/item-1',
        expectedSettings: '/v2/projects/umino-test/settings',
      },
    ];

    for (const testCase of cases) {
      expect(testCase.detail).toBe(testCase.expectedDetail);
      expect(testCase.settings).toBe(testCase.expectedSettings);
    }
  });
});
