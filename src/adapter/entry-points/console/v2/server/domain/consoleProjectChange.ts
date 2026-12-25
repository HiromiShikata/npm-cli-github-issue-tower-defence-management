import type { ConsoleProject } from './consoleProject';

export type ConsoleProjectChange = {
  kind: 'upsertProject';
  project: ConsoleProject;
};
