import type { FieldOption, Project } from '../../domain/entities/Project';
import type { RequiredProjectFieldDefinition } from '../../domain/entities/RequiredProjectField';
import type { ProjectRepository } from '../../domain/usecases/adapter-interfaces/ProjectRepository';
import { BaseGitHubRepository } from './BaseGitHubRepository';
import {
  isMutationOperation,
  postGithubGraphqlJson,
} from './githubGraphqlClient';
import { throwIfGraphqlRateLimitError } from './issue/throwIfGraphqlRateLimitError';
import type { LocalStorageCacheRepository } from './LocalStorageCacheRepository';
import type { LocalStorageRepository } from './LocalStorageRepository';
import { ProjectIssuesCacheRepository } from './ProjectIssuesCacheRepository';
import {
  convertToFieldOptionColor,
  type ProjectFieldDefinition,
  projectFromDefinition,
} from './projectFieldDefinition';
import {
  isHttpStatusResponse,
  type ProjectLocation,
  projectLocationFromUrl,
  RestProjectRepository,
} from './RestProjectRepository';

const ONE_HOUR_MS = 60 * 60 * 1000;

type UpdateFieldOptionsResponse = {
  data?: {
    updateProjectV2Field?: {
      projectV2Field?: {
        options: FieldOption[];
      } | null;
    } | null;
  };
  errors?: { message: string; type?: string }[];
};

const PROJECT_ID_DISK_CACHE_KEY_PREFIX = 'projectId';

const PROJECT_LOCATION_DISK_CACHE_KEY_PREFIX = 'projectLocation';

const RETRY_DELAY_AFTER_403_MS = 3_000;

export class GraphqlProjectRepository
  extends BaseGitHubRepository
  implements
    Pick<
      ProjectRepository,
      | 'getProject'
      | 'findProjectIdByUrl'
      | 'getByUrl'
      | 'updateStoryList'
      | 'updateStatusList'
      | 'listFieldNames'
      | 'createField'
    >
{
  private readonly projectIdCache = new Map<string, string>();
  private readonly fetchProjectIdFailedAt = new Map<string, number>();
  private readonly projectLocationCache = new Map<string, ProjectLocation>();
  private readonly projectCache?: Pick<
    LocalStorageCacheRepository,
    'getLatest' | 'set'
  >;
  private readonly projectIssuesCacheRepository: ProjectIssuesCacheRepository | null;
  private readonly restProjectRepository: RestProjectRepository;

  constructor(
    localStorageRepository: LocalStorageRepository,
    ghToken: string = process.env.GH_TOKEN || 'dummy',
    projectCache?: Pick<
      LocalStorageCacheRepository,
      'getLatest' | 'set' | 'getSingle' | 'setSingle' | 'withLock'
    >,
    readGhTokens: string[] = [],
  ) {
    super(localStorageRepository, ghToken, readGhTokens);
    this.projectCache = projectCache;
    this.projectIssuesCacheRepository =
      projectCache === undefined
        ? null
        : new ProjectIssuesCacheRepository(projectCache);
    this.restProjectRepository = new RestProjectRepository(
      localStorageRepository,
      ghToken,
      readGhTokens,
    );
  }

  private readProjectLocationFromDiskCache = async (
    projectId: Project['id'],
  ): Promise<ProjectLocation | null> => {
    if (!this.projectCache) {
      return null;
    }
    let cache: { value: object; timestamp: Date } | null;
    try {
      cache = await this.projectCache.getLatest(
        `${PROJECT_LOCATION_DISK_CACHE_KEY_PREFIX}-${projectId}`,
      );
    } catch (error) {
      console.warn(
        `GraphqlProjectRepository: reading the project location disk cache failed, falling back to the GraphQL project query. projectId: ${projectId}, error: ${String(error)}`,
      );
      return null;
    }
    if (!cache) {
      return null;
    }
    const value: unknown = cache.value;
    if (
      typeof value !== 'object' ||
      value === null ||
      !('owner' in value) ||
      !('ownerType' in value) ||
      !('projectNumber' in value) ||
      typeof value.owner !== 'string' ||
      typeof value.projectNumber !== 'number' ||
      (value.ownerType !== 'users' && value.ownerType !== 'orgs')
    ) {
      return null;
    }
    return {
      owner: value.owner,
      ownerType: value.ownerType,
      projectNumber: value.projectNumber,
    };
  };

  private rememberProjectLocation = async (
    projectId: Project['id'],
    location: ProjectLocation,
  ): Promise<void> => {
    this.projectLocationCache.set(projectId, location);
    if (!this.projectCache) {
      return;
    }
    try {
      await this.projectCache.set(
        `${PROJECT_LOCATION_DISK_CACHE_KEY_PREFIX}-${projectId}`,
        location,
      );
    } catch (error) {
      console.warn(
        `GraphqlProjectRepository: writing the project location disk cache failed, every later process will fall back to the GraphQL project query. projectId: ${projectId}, error: ${String(error)}`,
      );
    }
  };

  private findProjectLocation = async (
    projectId: Project['id'],
  ): Promise<ProjectLocation | null> => {
    const cached = this.projectLocationCache.get(projectId);
    if (cached) {
      return cached;
    }
    const diskCached = await this.readProjectLocationFromDiskCache(projectId);
    if (diskCached) {
      this.projectLocationCache.set(projectId, diskCached);
      return diskCached;
    }
    return null;
  };

  private readProjectIdFromDiskCache = async (
    cacheKey: string,
  ): Promise<string | null> => {
    if (!this.projectCache) {
      return null;
    }
    let cache: { value: object; timestamp: Date } | null;
    try {
      cache = await this.projectCache.getLatest(
        `${PROJECT_ID_DISK_CACHE_KEY_PREFIX}-${cacheKey}`,
      );
    } catch {
      return null;
    }
    if (!cache) {
      return null;
    }
    if (
      'projectId' in cache.value &&
      typeof cache.value.projectId === 'string'
    ) {
      return cache.value.projectId;
    }
    return null;
  };

  private writeProjectIdToDiskCache = async (
    cacheKey: string,
    projectId: string,
  ): Promise<void> => {
    if (!this.projectCache) {
      return;
    }
    try {
      await this.projectCache.set(
        `${PROJECT_ID_DISK_CACHE_KEY_PREFIX}-${cacheKey}`,
        { projectId },
      );
    } catch {
      return;
    }
  };

  extractProjectFromUrl = (
    projectUrl: string,
  ): {
    owner: string;
    projectNumber: number;
  } => {
    const url = new URL(projectUrl);
    const path = url.pathname.split('/');
    const owner = path[2];
    const projectNumber = parseInt(path[4], 10);
    return { owner, projectNumber };
  };
  fetchProjectId = async (
    login: string,
    projectNumber: number,
  ): Promise<string> => {
    const cacheKey = `${login}:${projectNumber}`;
    const cached = this.projectIdCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const diskCached = await this.readProjectIdFromDiskCache(cacheKey);
    if (diskCached) {
      this.projectIdCache.set(cacheKey, diskCached);
      return diskCached;
    }
    const failedAt = this.fetchProjectIdFailedAt.get(cacheKey);
    if (failedAt !== undefined && Date.now() - failedAt < ONE_HOUR_MS) {
      throw new Error(
        `fetchProjectId for ${login}/${projectNumber} is in backoff after a recent failure`,
      );
    }
    const graphqlQuery = {
      query: `query GetProjectID($login: String!, $number: Int!) {
  organization(login: $login) {
    projectV2(number: $number) {
      id
      databaseId
    }
  }
  user(login: $login){
    projectV2(number: $number){
      id
      databaseId
    }
  }
}`,
      variables: {
        login: login,
        number: projectNumber,
      },
    };

    let response: {
      data?: {
        organization?: {
          projectV2?: {
            id: string;
            databaseId: number;
          } | null;
        } | null;
        user?: {
          projectV2?: {
            id: string;
            databaseId: number;
          } | null;
        } | null;
      } | null;
      errors?: { message: string; type?: string }[];
    };
    try {
      response = await postGithubGraphqlJson<{
        data?: {
          organization?: {
            projectV2?: {
              id: string;
              databaseId: number;
            } | null;
          } | null;
          user?: {
            projectV2?: {
              id: string;
              databaseId: number;
            } | null;
          } | null;
        } | null;
        errors?: { message: string; type?: string }[];
      }>({
        ghToken: isMutationOperation(graphqlQuery.query)
          ? this.ghToken
          : this.selectReadToken(),
        query: graphqlQuery.query,
        variables: graphqlQuery.variables,
      });
    } catch (error) {
      this.fetchProjectIdFailedAt.set(cacheKey, Date.now());
      throw new Error(
        `fetchProjectId network error for ${login}/${projectNumber}: ${String(error)}`,
        { cause: error },
      );
    }
    throwIfGraphqlRateLimitError(response);

    if (!response.data) {
      this.fetchProjectIdFailedAt.set(cacheKey, Date.now());
      const errorMessages = response.errors
        ? response.errors.map((e) => e.message).join('; ')
        : 'no data field in response';
      throw new Error(
        `GitHub GraphQL API returned no data for fetchProjectId: ${errorMessages}`,
      );
    }
    const projectId =
      response.data.organization?.projectV2?.id ||
      response.data.user?.projectV2?.id;
    if (!projectId) {
      this.fetchProjectIdFailedAt.set(cacheKey, Date.now());
      throw new Error(
        `fetchProjectId: project not found for ${login}/${projectNumber}`,
      );
    }
    this.projectIdCache.set(cacheKey, projectId);
    await this.writeProjectIdToDiskCache(cacheKey, projectId);
    await this.rememberProjectLocation(projectId, {
      owner: login,
      ownerType: response.data.organization?.projectV2?.id ? 'orgs' : 'users',
      projectNumber,
    });
    return projectId;
  };
  findProjectIdByUrl = async (
    projectUrl: string,
  ): Promise<Project['id'] | null> => {
    const { owner, projectNumber } = this.extractProjectFromUrl(projectUrl);
    return await this.fetchProjectId(owner, projectNumber);
  };
  getProject = async (projectId: Project['id']): Promise<Project | null> => {
    const location = await this.findProjectLocation(projectId);
    if (location) {
      const project = await this.restProjectRepository.getProject(location);
      if (project) {
        return project;
      }
      console.warn(
        `GraphqlProjectRepository: the recorded project location no longer resolves over REST, re-reading the project over GraphQL. projectId: ${projectId}, owner: ${location.owner}, projectNumber: ${location.projectNumber}`,
      );
      this.projectLocationCache.delete(projectId);
    }
    return await this.fetchProjectByGraphql(projectId);
  };

  private fetchProjectByGraphql = async (
    projectId: Project['id'],
  ): Promise<Project | null> => {
    const query = `query GetProjectV2($projectId: ID!) {
  node(id: $projectId) {
    ... on ProjectV2 {
      id
      databaseId
      title
      shortDescription
      public
      closed
      createdAt
      updatedAt
      number
      url
      fields(first: 100) {
        nodes {
          ... on ProjectV2Field {
            id
            databaseId
            name
            dataType
          }
          ... on ProjectV2IterationField {
            id
            databaseId
            name
            dataType
            configuration {
              iterations {
                startDate
                duration
                title
              }
            }
          }
          ... on ProjectV2SingleSelectField {
            id
            databaseId
            name
            dataType
            options {
              id
              name
              description
              color
            }
          }
        }
      }
    }
  }
}

`;
    const variables = {
      projectId: projectId,
    };
    type ProjectNodeResponse = {
      data?: {
        node: {
          id: string;
          databaseId: number;
          title: string;
          shortDescription: string;
          public: boolean;
          closed: boolean;
          createdAt: string;
          updatedAt: string;
          number: number;
          url: string;
          fields: {
            nodes: {
              id: string;
              databaseId: number;
              name: string;
              dataType: string;
              configuration: {
                iterations: {
                  startDate: string;
                  duration: string;
                  title: string;
                }[];
              };
              options?: {
                id: string;
                name: string;
                description: string;
                color: string;
              }[];
            }[];
          };
        };
      };
      errors?: { message: string; type?: string }[];
    };
    const readToken = isMutationOperation(query)
      ? this.ghToken
      : this.selectReadToken();
    const response = await postGithubGraphqlJson<ProjectNodeResponse>({
      ghToken: readToken,
      query,
      variables,
    });
    throwIfGraphqlRateLimitError(response);
    if (!response.data) {
      const errorMessages = response.errors
        ? response.errors.map((e) => e.message).join('; ')
        : 'no data field in response';
      throw new Error(
        `GitHub GraphQL API returned no data for getProject: ${errorMessages}`,
      );
    }
    let project = response.data.node;
    if (!project && readToken !== this.ghToken) {
      const fallbackResponse = await postGithubGraphqlJson<ProjectNodeResponse>(
        {
          ghToken: this.ghToken,
          query,
          variables,
        },
      );
      throwIfGraphqlRateLimitError(fallbackResponse);
      if (fallbackResponse.data) {
        project = fallbackResponse.data.node;
      } else {
        const fallbackErrors = fallbackResponse.errors
          ? fallbackResponse.errors.map((e) => e.message).join('; ')
          : 'no data field in response';
        console.warn(
          `GraphqlProjectRepository: write-token fallback for GetProjectV2 also failed: ${fallbackErrors}`,
        );
      }
    }
    if (!project) {
      return null;
    }
    const fields: ProjectFieldDefinition[] = project.fields.nodes.map(
      (field) => ({
        fieldId: field.id,
        databaseId: field.databaseId,
        name: field.name,
        options: (field.options ?? []).map((option) => ({
          id: option.id,
          name: option.name,
          color: convertToFieldOptionColor(option.color),
          description: option.description,
        })),
      }),
    );
    const location = projectLocationFromUrl(project.url);
    if (location) {
      await this.rememberProjectLocation(project.id, location);
    }
    return projectFromDefinition({
      id: project.id,
      url: project.url,
      databaseId: project.databaseId,
      name: project.title,
      fields,
    });
  };
  getByUrl = async (url: string): Promise<Project> => {
    const projectId = await this.findProjectIdByUrl(url);
    if (!projectId) {
      throw new Error(`Project not found for URL: ${url}`);
    }
    const project = await this.getProject(projectId);
    if (!project) {
      throw new Error(`Project not found for ID: ${projectId}`);
    }
    return project;
  };
  listFieldNames = async (project: Project): Promise<string[]> => {
    const location =
      projectLocationFromUrl(project.url) ??
      (await this.findProjectLocation(project.id));
    if (!location) {
      throw new Error(
        `listFieldNames: project location is unknown for ${project.id}`,
      );
    }
    try {
      return await this.restProjectRepository.listFieldNames(location);
    } catch (error) {
      if (!isHttpStatusResponse(error, 403)) {
        throw error;
      }
      console.warn(
        `GraphqlProjectRepository: listFieldNames received 403 from the fields endpoint, retrying after ${RETRY_DELAY_AFTER_403_MS} ms. owner: ${location.owner}, projectNumber: ${location.projectNumber}, error: ${String(error)}`,
      );
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_DELAY_AFTER_403_MS),
      );
      return await this.restProjectRepository.listFieldNames(location);
    }
  };
  createField = async (
    project: Project,
    field: RequiredProjectFieldDefinition,
  ): Promise<void> => {
    const mutation = `mutation CreateProjectV2Field($projectId: ID!, $dataType: ProjectV2CustomFieldType!, $name: String!, $singleSelectOptions: [ProjectV2SingleSelectFieldOptionInput!]) {
  createProjectV2Field(input: {
    projectId: $projectId
    dataType: $dataType
    name: $name
    singleSelectOptions: $singleSelectOptions
  }) {
    projectV2Field {
      ... on ProjectV2FieldCommon {
        id
        name
      }
    }
  }
}`;
    const response = await postGithubGraphqlJson<{
      data?: {
        createProjectV2Field: {
          projectV2Field: { id: string; name: string };
        };
      };
      errors?: { message: string; type?: string }[];
    }>({
      ghToken: isMutationOperation(mutation)
        ? this.ghToken
        : this.selectReadToken(),
      query: mutation,
      variables: {
        projectId: project.id,
        dataType: field.dataType,
        name: field.name,
        singleSelectOptions:
          field.dataType === 'SINGLE_SELECT'
            ? field.options.map(({ name, color, description }) => ({
                name,
                color,
                description,
              }))
            : null,
      },
    });
    throwIfGraphqlRateLimitError(response);
    if (!response.data?.createProjectV2Field?.projectV2Field) {
      const errorMessages = response.errors
        ? response.errors.map((e) => e.message).join('; ')
        : 'no projectV2Field in response';
      throw new Error(
        `GitHub GraphQL API failed to create field ${field.name}: ${errorMessages}`,
      );
    }
  };
  private readUpdatedFieldOptions = (
    method: string,
    response: UpdateFieldOptionsResponse,
  ): FieldOption[] => {
    const options =
      response.data?.updateProjectV2Field?.projectV2Field?.options;
    if (!options) {
      const errorMessages = response.errors
        ? response.errors.map((e) => e.message).join('; ')
        : 'no data field in response';
      throw new Error(
        `GitHub GraphQL API returned no data for ${method}: ${errorMessages}`,
      );
    }
    return options;
  };
  updateStoryList = async (
    project: Project,
    newStoryList: (Omit<FieldOption, 'id'> & {
      id: FieldOption['id'] | null;
    })[],
  ): Promise<FieldOption[]> => {
    if (!project.story) {
      throw new Error('Project has no story field');
    }
    const mutation = `mutation UpdateStoryOptions($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
  updateProjectV2Field(input: {
    fieldId: $fieldId
    singleSelectOptions: $options
  }) {
    projectV2Field {
      ... on ProjectV2SingleSelectField {
        options {
          id
          name
          color
          description
        }
      }
    }
  }
}`;
    const variables = {
      fieldId: project.story.fieldId,
      options: newStoryList.map(({ id, name, color, description }) => ({
        ...(id !== null ? { id } : {}),
        name,
        color,
        description,
      })),
    };
    console.log(
      `updateStoryList: fieldId=${project.story.fieldId} optionCount=${newStoryList.length} names=${JSON.stringify(newStoryList.map((o) => o.name))}`,
    );
    const response = await postGithubGraphqlJson<UpdateFieldOptionsResponse>({
      ghToken: isMutationOperation(mutation)
        ? this.ghToken
        : this.selectReadToken(),
      query: mutation,
      variables,
    });
    throwIfGraphqlRateLimitError(response);
    const options = this.readUpdatedFieldOptions('updateStoryList', response);
    await this.projectIssuesCacheRepository?.updateFieldOptions(
      project.id,
      project.story.fieldId,
      options,
    );
    return options;
  };
  updateAgentList = async (
    project: Project,
    newAgentList: (Omit<FieldOption, 'id'> & {
      id: FieldOption['id'] | null;
    })[],
  ): Promise<FieldOption[]> => {
    if (!project.agent) {
      throw new Error('Project has no agent field');
    }
    const mutation = `mutation UpdateAgentOptions($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
  updateProjectV2Field(input: {
    fieldId: $fieldId
    singleSelectOptions: $options
  }) {
    projectV2Field {
      ... on ProjectV2SingleSelectField {
        options {
          id
          name
          color
          description
        }
      }
    }
  }
}`;
    const variables = {
      fieldId: project.agent.fieldId,
      options: newAgentList.map(({ id, name, color, description }) => ({
        ...(id !== null ? { id } : {}),
        name,
        color,
        description,
      })),
    };
    const response = await postGithubGraphqlJson<UpdateFieldOptionsResponse>({
      ghToken: isMutationOperation(mutation)
        ? this.ghToken
        : this.selectReadToken(),
      query: mutation,
      variables,
    });
    throwIfGraphqlRateLimitError(response);
    return this.readUpdatedFieldOptions('updateAgentList', response);
  };
  updateNextActionHourList = async (
    project: Project,
    newHourList: (Omit<FieldOption, 'id'> & {
      id: FieldOption['id'] | null;
    })[],
  ): Promise<FieldOption[]> => {
    if (!project.nextActionHour) {
      throw new Error('Project has no nextActionHour field');
    }
    const mutation = `mutation UpdateNextActionHourOptions($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
  updateProjectV2Field(input: {
    fieldId: $fieldId
    singleSelectOptions: $options
  }) {
    projectV2Field {
      ... on ProjectV2SingleSelectField {
        options {
          id
          name
          color
          description
        }
      }
    }
  }
}`;
    const variables = {
      fieldId: project.nextActionHour.fieldId,
      options: newHourList.map(({ id, name, color, description }) => ({
        ...(id !== null ? { id } : {}),
        name,
        color,
        description,
      })),
    };
    const response = await postGithubGraphqlJson<UpdateFieldOptionsResponse>({
      ghToken: isMutationOperation(mutation)
        ? this.ghToken
        : this.selectReadToken(),
      query: mutation,
      variables,
    });
    throwIfGraphqlRateLimitError(response);
    return this.readUpdatedFieldOptions('updateNextActionHourList', response);
  };
  updateStatusList = async (
    project: Project,
    newStatusList: (Omit<FieldOption, 'id'> & {
      id: FieldOption['id'] | null;
    })[],
  ): Promise<FieldOption[]> => {
    const mutation = `mutation UpdateStatusOptions($fieldId: ID!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
  updateProjectV2Field(input: {
    fieldId: $fieldId
    singleSelectOptions: $options
  }) {
    projectV2Field {
      ... on ProjectV2SingleSelectField {
        options {
          id
          name
          color
          description
        }
      }
    }
  }
}`;
    const variables = {
      fieldId: project.status.fieldId,
      options: newStatusList.map(({ id, name, color, description }) => ({
        ...(id !== null ? { id } : {}),
        name,
        color,
        description,
      })),
    };
    const response = await postGithubGraphqlJson<UpdateFieldOptionsResponse>({
      ghToken: isMutationOperation(mutation)
        ? this.ghToken
        : this.selectReadToken(),
      query: mutation,
      variables,
    });
    throwIfGraphqlRateLimitError(response);
    const options = this.readUpdatedFieldOptions('updateStatusList', response);
    await this.projectIssuesCacheRepository?.updateFieldOptions(
      project.id,
      project.status.fieldId,
      options,
    );
    return options;
  };
}
