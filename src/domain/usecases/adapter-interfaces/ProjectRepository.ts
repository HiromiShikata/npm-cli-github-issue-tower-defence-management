import type { FieldOption, Project } from '../../entities/Project';
import type { RequiredProjectFieldDefinition } from '../../entities/RequiredProjectField';

export interface ProjectRepository {
  listFieldNames: (project: Project) => Promise<string[]>;
  createField: (
    project: Project,
    field: RequiredProjectFieldDefinition,
  ) => Promise<void>;
  findProjectIdByUrl: (projectUrl: string) => Promise<Project['id'] | null>;
  getProject: (projectId: Project['id']) => Promise<Project | null>;
  updateStoryList: (
    projectId: Project,
    storyOption: (Omit<FieldOption, 'id'> & { id: FieldOption['id'] | null })[],
  ) => Promise<FieldOption[]>;
  updateStatusList: (
    project: Project,
    statusOptions: (Omit<FieldOption, 'id'> & {
      id: FieldOption['id'] | null;
    })[],
  ) => Promise<FieldOption[]>;
  updateAgentList: (
    project: Project,
    agentOptions: (Omit<FieldOption, 'id'> & {
      id: FieldOption['id'] | null;
    })[],
  ) => Promise<FieldOption[]>;
  updateNextActionHourList: (
    project: Project,
    hourOptions: (Omit<FieldOption, 'id'> & {
      id: FieldOption['id'] | null;
    })[],
  ) => Promise<FieldOption[]>;
  getByUrl: (url: string) => Promise<Project>;
}
