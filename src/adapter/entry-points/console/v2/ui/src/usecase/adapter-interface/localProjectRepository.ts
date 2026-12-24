import type { Project } from '../../domain/Project';
export type LocalProjectRepository = {
  load: (pjcode: string) => Promise<Project | undefined>;
  save: (project: Project) => Promise<void>;
};
