import dotenv from 'dotenv';
import { getStoryObjectMap } from './adapter/entry-points/function/getStoryObjectMap';
import { HandleScheduledEventUseCaseHandler } from './adapter/entry-points/handlers/HandleScheduledEventUseCaseHandler';
import { projectRepositoryScopeLoad } from './adapter/repositories/projectRepositoryScopeLoad';

dotenv.config();
export const hello = (name: string) => `hello ${name}`;
export { Issue } from './domain/entities/Issue';
export { Project } from './domain/entities/Project';
export const scheduledEvent = new HandleScheduledEventUseCaseHandler(
  projectRepositoryScopeLoad,
).handle;
export { StoryObject, StoryObjectMap } from './domain/entities/StoryObjectMap';
export { getStoryObjectMap };
