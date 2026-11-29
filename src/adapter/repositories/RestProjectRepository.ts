import ky from 'ky';
import type { Project } from '../../domain/entities/Project';
import { BaseGitHubRepository } from './BaseGitHubRepository';
import {
  convertToFieldOptionColor,
  type ProjectDefinition,
  type ProjectFieldDefinition,
  projectFromDefinition,
} from './projectFieldDefinition';

export const GITHUB_REST_REQUEST_TIMEOUT_MS = 120_000;

export type ProjectLocation = {
  owner: string;
  ownerType: 'users' | 'orgs';
  projectNumber: number;
};

type RestProjectResponse = {
  id: number;
  node_id: string;
  title: string;
};

type RestProjectFieldResponse = {
  id: number;
  node_id: string;
  name: string;
  options?: {
    id: string;
    name: { raw: string };
    description: { raw: string };
    color: string;
  }[];
};

export const isHttpStatusResponse = (
  error: unknown,
  status: number,
): boolean => {
  if (typeof error !== 'object' || error === null || !('response' in error)) {
    return false;
  }
  const response = error.response;
  return (
    typeof response === 'object' &&
    response !== null &&
    'status' in response &&
    response.status === status
  );
};

export const projectUrlFromLocation = (location: ProjectLocation): string =>
  `https://github.com/${location.ownerType}/${location.owner}/projects/${location.projectNumber}`;

export const projectLocationFromUrl = (
  projectUrl: string,
): ProjectLocation | null => {
  const match = projectUrl.match(
    /https:\/\/github\.com\/(users|orgs)\/([^/]+)\/projects\/(\d+)/,
  );
  if (!match) {
    return null;
  }
  const [, ownerType, owner, projectNumberText] = match;
  return {
    owner,
    ownerType: ownerType === 'orgs' ? 'orgs' : 'users',
    projectNumber: parseInt(projectNumberText, 10),
  };
};

export class RestProjectRepository extends BaseGitHubRepository {
  private projectApiUrl = (location: ProjectLocation): string =>
    `https://api.github.com/${location.ownerType}/${location.owner}/projectsV2/${location.projectNumber}`;

  private requestHeaders = (): Record<string, string> => ({
    Authorization: `token ${this.selectReadToken()}`,
    Accept: 'application/vnd.github+json',
  });

  listFieldDefinitions = async (
    location: ProjectLocation,
  ): Promise<ProjectFieldDefinition[]> => {
    const fields = await ky
      .get(`${this.projectApiUrl(location)}/fields`, {
        searchParams: { per_page: 100 },
        headers: this.requestHeaders(),
        timeout: GITHUB_REST_REQUEST_TIMEOUT_MS,
      })
      .json<RestProjectFieldResponse[]>();
    return fields.map((field) => ({
      fieldId: field.node_id,
      databaseId: field.id,
      name: field.name,
      options: (field.options ?? []).map((option) => ({
        id: option.id,
        name: option.name.raw,
        color: convertToFieldOptionColor(option.color),
        description: option.description.raw,
      })),
    }));
  };

  listFieldNames = async (location: ProjectLocation): Promise<string[]> => {
    const fields = await this.listFieldDefinitions(location);
    return fields.map((field) => field.name);
  };

  getProject = async (location: ProjectLocation): Promise<Project | null> => {
    let project: RestProjectResponse;
    let fields: ProjectFieldDefinition[];
    try {
      [project, fields] = await Promise.all([
        ky
          .get(this.projectApiUrl(location), {
            headers: this.requestHeaders(),
            timeout: GITHUB_REST_REQUEST_TIMEOUT_MS,
          })
          .json<RestProjectResponse>(),
        this.listFieldDefinitions(location),
      ]);
    } catch (error) {
      if (
        isHttpStatusResponse(error, 404) ||
        isHttpStatusResponse(error, 403)
      ) {
        return null;
      }
      throw error;
    }
    const definition: ProjectDefinition = {
      id: project.node_id,
      url: projectUrlFromLocation(location),
      databaseId: project.id,
      name: project.title,
      fields,
    };
    return projectFromDefinition(definition);
  };
}
