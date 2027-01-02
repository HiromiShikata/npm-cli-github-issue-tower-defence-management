import { z } from 'zod';
import type { Project } from '../../domain/Project';
import type { ProjectItem } from '../../domain/ProjectItem';
import type { Story } from '../../domain/Story';

export const httpServerProjectItemDtoSchema = z.object({
  projectItemId: z.string(),
  kind: z.enum(['Issue', 'PullRequest']),
  number: z.number().int(),
  title: z.string(),
  status: z.string(),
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
  repositoryNameWithOwner: z.string().optional(),
  createdAt: z.string().optional(),
  executiveSummary: z.string().nullable().optional(),
});

export const httpServerProjectDtoSchema = z.object({
  pjcode: z.string(),
  name: z.string(),
  githubProjectUrl: z.string(),
  assigneeLogin: z.string().optional(),
  visibleAssigneeLogins: z.array(z.string()).optional(),
  workflowBlockerStoryName: z.string().nullable().optional(),
  statusOptions: z
    .array(z.object({ name: z.string(), color: z.string() }))
    .optional(),
  agentOptions: z
    .array(
      z.object({
        agentOptionId: z.string(),
        name: z.string(),
        color: z.string(),
      }),
    )
    .optional(),
});

export const httpServerStoryDtoSchema = z.object({
  storyOptionId: z.string(),
  name: z.string(),
  color: z.string(),
  description: z.string(),
  order: z.number().int(),
});

export const httpServerSnapshotBodySchema = z.object({
  latestRevision: z.number().int(),
  project: httpServerProjectDtoSchema,
  stories: z.array(httpServerStoryDtoSchema),
  projectItems: z.array(httpServerProjectItemDtoSchema),
  defaultNameWithOwner: z.string().nullable(),
});

export const httpServerChangeDtoSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('upsert'),
    projectItem: httpServerProjectItemDtoSchema,
  }),
  z.object({ kind: z.literal('delete'), projectItemId: z.string() }),
  z.object({ kind: z.literal('upsertStory'), story: httpServerStoryDtoSchema }),
  z.object({ kind: z.literal('deleteStory'), storyOptionId: z.string() }),
  z.object({
    kind: z.literal('upsertProject'),
    project: httpServerProjectDtoSchema,
  }),
]);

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
): ProjectItem => {
  const { createdAt, nextActionDate, updatedAt, ...fields } = dto;
  return {
    ...fields,
    nextActionDate:
      nextActionDate === null
        ? null
        : mapDate(nextActionDate, 'nextActionDate'),
    updatedAt: mapDate(updatedAt, 'updatedAt'),
    ...(createdAt === undefined
      ? {}
      : { createdAt: mapDate(createdAt, 'createdAt') }),
  };
};

export const mapHttpServerProjectDto = (
  dto: z.infer<typeof httpServerProjectDtoSchema>,
): Project => dto;

export const mapHttpServerStoryDto = (
  dto: z.infer<typeof httpServerStoryDtoSchema>,
): Story => dto;
