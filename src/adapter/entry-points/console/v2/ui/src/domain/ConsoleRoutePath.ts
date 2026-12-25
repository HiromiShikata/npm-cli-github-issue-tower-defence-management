import type { ProjectTabName } from './ProjectTab';
import { PROJECT_TAB_URL_SEGMENTS } from './ProjectTabUrlSegment';

export const buildV1ProjectTabPath = (input: {
  pjcode: string;
  tabName: ProjectTabName;
}): string =>
  `/projects/${encodeURIComponent(input.pjcode)}/${PROJECT_TAB_URL_SEGMENTS[input.tabName]}`;

export const buildV2ProjectTabPath = (input: {
  pjcode: string;
  tabName: ProjectTabName;
}): string =>
  `/v2/projects/${encodeURIComponent(input.pjcode)}/${PROJECT_TAB_URL_SEGMENTS[input.tabName]}`;

export const buildV2ProjectItemDetailPath = (input: {
  pjcode: string;
  projectItemId: string;
}): string =>
  `/v2/projects/${encodeURIComponent(input.pjcode)}/items/${encodeURIComponent(input.projectItemId)}`;

export const buildV2ProjectSettingsPath = (input: { pjcode: string }): string =>
  `/v2/projects/${encodeURIComponent(input.pjcode)}/settings`;
