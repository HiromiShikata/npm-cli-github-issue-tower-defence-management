import { z } from 'zod';
import type { Project } from '../../domain/Project';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { Story } from '../../domain/Story';

export const httpServerProjectItemDtoSchema = z.object({
  projectItemId: z.string(),
  kind: z.enum(['Issue', 'PullRequest']),
  number: z.number().int(),
  title: z.string(),
  status: z.string().nullable(),
  storyOptionId: z.string().nullable(),
  agent: z.string().nullable(),
  nextActionDate: z.string().nullable(),
  nextActionHour: z.number().int().nullable(),
  updatedAt: z.string(),
  isClosed: z.boolean(),
  assigneeLogins: z.array(z.string()),
  dependedIssueUrls: z.array(z.string()),
  statusLabelTargetStatus: z.string().nullable(),
  hasStatusLabelMismatch: z.boolean(),
});

export const httpServerProjectDtoSchema = z.object({
  pjcode: z.string(),
  name: z.string(),
  githubProjectUrl: z.string(),
});

export const httpServerStoryDtoSchema = z.object({
  storyOptionId: z.string(),
  name: z.string(),
  color: z.string(),
  description: z.string(),
  order: z.number().int(),
});

export const httpServerSnapshotBodySchema = z.object({
  revision: z.number().int(),
  project: httpServerProjectDtoSchema,
  stories: z.array(httpServerStoryDtoSchema),
  projectItems: z.array(httpServerProjectItemDtoSchema),
});

export type HttpServerProjectItemDto = z.infer<
  typeof httpServerProjectItemDtoSchema
>;

const mapDate = (value: string, field: string): Date => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`Invalid ${field}`);
  return date;
};

export const mapHttpServerProjectItemDto = (
  dto: HttpServerProjectItemDto,
): ProjectItem => ({
  ...dto,
  nextActionDate:
    dto.nextActionDate === null
      ? null
      : mapDate(dto.nextActionDate, 'nextActionDate'),
  updatedAt: mapDate(dto.updatedAt, 'updatedAt'),
});

export const mapHttpServerProjectDto = (
  dto: z.infer<typeof httpServerProjectDtoSchema>,
): Project => dto;

export const mapHttpServerStoryDto = (
  dto: z.infer<typeof httpServerStoryDtoSchema>,
): Story => dto;
