import dotenv from 'dotenv';
import { HandleScheduledEventUseCaseHandler } from './adapter/entry-points/handlers/HandleScheduledEventUseCaseHandler';
import { getStoryObjectMap } from './adapter/entry-points/function/getStoryObjectMap';
import { projectRepositoryScopeLoad } from './adapter/repositories/projectRepositoryScopeLoad';
dotenv.config();
export const hello = (name: string) => `hello ${name}`;
export type { Project } from './domain/entities/Project';
export type { Issue } from './domain/entities/Issue';
export const scheduledEvent = new HandleScheduledEventUseCaseHandler(
  projectRepositoryScopeLoad,
).handle;
export { getStoryObjectMap };
export type {
  StoryObject,
  StoryObjectMap,
} from './domain/entities/StoryObjectMap';
