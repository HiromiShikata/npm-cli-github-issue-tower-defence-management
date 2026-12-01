import { FieldOption, Project } from '../entities/Project';
import { findInsertIndexByColorOrder } from '../entities/FieldOptionColorOrder';
import { normalizeProjectFieldName } from '../entities/ProjectFieldName';
import {
  AGENT_FIELD_NAME,
  NEXT_ACTION_HOUR_FIELD_NAME,
  REQUIRED_PROJECT_FIELDS,
  RETIRED_STORY_OPTION_NAMES,
  STORY_FIELD_NAME,
} from '../entities/RequiredProjectField';
import { AgentDefaultRepository } from './adapter-interfaces/AgentDefaultRepository';
import { ProjectRepository } from './adapter-interfaces/ProjectRepository';

type OptionToSubmit = Omit<FieldOption, 'id'> & {
  id: FieldOption['id'] | null;
};

export class ProjectRequiredFieldCreateUseCase {
  constructor(
    private readonly projectRepository: Pick<
      ProjectRepository,
      | 'getByUrl'
      | 'listFieldNames'
      | 'createField'
      | 'updateStoryList'
      | 'updateAgentList'
      | 'updateNextActionHourList'
    >,
    private readonly agentDefaultRepository: Pick<
      AgentDefaultRepository,
      'setAgentFieldDefault'
    > | null = null,
  ) {}

  run = async (params: {
    projectUrl: string;
    agents?: string[] | null;
    defaultAgentName?: string | null;
  }): Promise<void> => {
    const project = await this.projectRepository.getByUrl(params.projectUrl);
    await this.createMissingFields(project);
    const updatedProject = await this.projectRepository.getByUrl(
      params.projectUrl,
    );
    await this.reconcileStoryOptions(updatedProject);
    await this.reconcileNextActionHourOptions(updatedProject);
    await this.reconcileAgentOptions(
      updatedProject,
      params.agents ?? null,
      params.defaultAgentName ?? null,
    );
  };

  private createMissingFields = async (project: Project): Promise<void> => {
    const existingFieldNames = (
      await this.projectRepository.listFieldNames(project)
    ).map(normalizeProjectFieldName);
    for (const required of REQUIRED_PROJECT_FIELDS) {
      if (
        existingFieldNames.includes(normalizeProjectFieldName(required.name))
      ) {
        continue;
      }
      await this.projectRepository.createField(project, required);
    }
  };

  private buildMergedStoryOptions = (
    existingStories: FieldOption[],
    requiredOptions: Omit<FieldOption, 'id'>[],
  ): {
    mergedOptions: OptionToSubmit[];
    addedCount: number;
    removedCount: number;
  } => {
    const retainedStories = existingStories.filter(
      (o) => !this.isRetiredStoryOption(o.name),
    );
    const removedCount = existingStories.length - retainedStories.length;
    const mergedOptions: OptionToSubmit[] = retainedStories.map((o) => ({
      ...o,
    }));
    let addedCount = 0;
    let previousRequiredIndex = -1;
    for (const required of requiredOptions) {
      const existingIndex = mergedOptions.findIndex((o) =>
        this.optionNameSatisfies(o.name, required.name),
      );
      if (existingIndex >= 0) {
        previousRequiredIndex = existingIndex;
        continue;
      }
      const previousRequiredOption: OptionToSubmit | null =
        previousRequiredIndex >= 0
          ? mergedOptions[previousRequiredIndex]
          : null;
      const insertIndex =
        previousRequiredOption !== null &&
        previousRequiredOption.color === required.color
          ? previousRequiredIndex + 1
          : this.findStoryOptionInsertIndexByColorOrder(
              mergedOptions,
              required.color,
              previousRequiredIndex + 1,
            );
      mergedOptions.splice(insertIndex, 0, { ...required, id: null });
      previousRequiredIndex = insertIndex;
      addedCount += 1;
    }
    return { mergedOptions, addedCount, removedCount };
  };

  private findStoryOptionInsertIndexByColorOrder = (
    mergedOptions: OptionToSubmit[],
    missingColor: FieldOption['color'],
    preferredInsertIndex: number,
  ): number => {
    return findInsertIndexByColorOrder(
      mergedOptions.map((option) => option.color),
      missingColor,
      preferredInsertIndex,
    );
  };

  private isRetiredStoryOption = (name: string): boolean =>
    RETIRED_STORY_OPTION_NAMES.some(
      (retiredName) =>
        normalizeProjectFieldName(name) ===
        normalizeProjectFieldName(retiredName),
    );

  private reconcileStoryOptions = async (project: Project): Promise<void> => {
    if (!project.story) {
      return;
    }
    const storyFieldDefinition = REQUIRED_PROJECT_FIELDS.find(
      (f) =>
        normalizeProjectFieldName(f.name) ===
        normalizeProjectFieldName(STORY_FIELD_NAME),
    );
    if (!storyFieldDefinition) {
      return;
    }
    const requiredOptions = storyFieldDefinition.options;
    const { addedCount, removedCount } = this.buildMergedStoryOptions(
      project.story.stories,
      requiredOptions,
    );
    if (addedCount + removedCount === 0) {
      return;
    }
    const latestProject = await this.projectRepository.getByUrl(project.url);
    if (!latestProject.story) {
      return;
    }
    const {
      mergedOptions: freshMergedOptions,
      addedCount: freshAddedCount,
      removedCount: freshRemovedCount,
    } = this.buildMergedStoryOptions(
      latestProject.story.stories,
      requiredOptions,
    );
    if (freshAddedCount + freshRemovedCount === 0) {
      return;
    }
    await this.projectRepository.updateStoryList(
      latestProject,
      freshMergedOptions,
    );
  };

  private reconcileNextActionHourOptions = async (
    project: Project,
  ): Promise<void> => {
    if (!project.nextActionHour) {
      return;
    }
    const hourFieldDefinition = REQUIRED_PROJECT_FIELDS.find(
      (f) =>
        normalizeProjectFieldName(f.name) ===
        normalizeProjectFieldName(NEXT_ACTION_HOUR_FIELD_NAME),
    );
    if (!hourFieldDefinition) {
      return;
    }
    const requiredOptions = hourFieldDefinition.options;
    const existingByName = new Map(
      project.nextActionHour.options.map((o) => [o.name, o]),
    );
    const missingOptions = requiredOptions.filter(
      (required) => !existingByName.has(required.name),
    );
    if (missingOptions.length === 0) {
      return;
    }
    const mergedOptions: OptionToSubmit[] = [
      ...project.nextActionHour.options.map((o) => ({ ...o })),
      ...missingOptions.map((o) => ({ ...o, id: null })),
    ];
    mergedOptions.sort((a, b) => parseInt(a.name, 10) - parseInt(b.name, 10));
    await this.projectRepository.updateNextActionHourList(
      project,
      mergedOptions,
    );
  };

  reconcileAgentOptions = async (
    project: Project,
    agentNames: string[] | null,
    defaultAgentName?: string | null,
  ): Promise<void> => {
    if (!agentNames || agentNames.length === 0) {
      return;
    }
    await this.reconcileAgentList(project, agentNames);
    if (
      defaultAgentName &&
      this.agentDefaultRepository &&
      agentNames.includes(defaultAgentName)
    ) {
      const latestProject = await this.projectRepository.getByUrl(project.url);
      await this.agentDefaultRepository.setAgentFieldDefault(
        latestProject,
        defaultAgentName,
      );
    }
  };

  private reconcileAgentList = async (
    project: Project,
    agentNames: string[],
  ): Promise<void> => {
    if (!project.agent) {
      await this.projectRepository.createField(project, {
        name: AGENT_FIELD_NAME,
        dataType: 'SINGLE_SELECT',
        options: agentNames.map((name) => ({
          name,
          color: 'GRAY' as const,
          description: '',
        })),
      });
      return;
    }
    const existingByNormalizedName = new Map(
      project.agent.options.map((o) => [normalizeProjectFieldName(o.name), o]),
    );
    const targetOptions: OptionToSubmit[] = agentNames.map((name) => {
      const existing = existingByNormalizedName.get(
        normalizeProjectFieldName(name),
      );
      return existing
        ? { ...existing }
        : { id: null, name, color: 'GRAY' as const, description: '' };
    });
    const existingNormalizedNames = project.agent.options.map((o) =>
      normalizeProjectFieldName(o.name),
    );
    const targetNormalizedNames = targetOptions.map((o) =>
      normalizeProjectFieldName(o.name),
    );
    const needsUpdate =
      existingNormalizedNames.length !== targetNormalizedNames.length ||
      existingNormalizedNames.some(
        (name, i) => name !== targetNormalizedNames[i],
      );
    if (!needsUpdate) {
      return;
    }
    await this.projectRepository.updateAgentList(project, targetOptions);
  };

  private optionNameSatisfies = (
    currentName: string,
    requiredName: string,
  ): boolean =>
    normalizeProjectFieldName(currentName).startsWith(
      normalizeProjectFieldName(requiredName),
    );

  static readonly AGENT_FIELD_NAME = AGENT_FIELD_NAME;
}
