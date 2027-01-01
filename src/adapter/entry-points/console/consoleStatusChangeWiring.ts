import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectIssuesCacheRepository } from '../../repositories/ProjectIssuesCacheRepository';
import {
  createConsoleListsRebuilder,
  type ConsoleProjectRepositoryResolver,
} from './consoleOperationApi';
import {
  createConsoleRepositoryProjectNameResolver,
  extractProjectOwner,
  extractRepositoryReference,
  type ConsoleGithubTokenResolver,
  type ConsoleProjectRepositories,
} from './consoleGithubTokenResolver';
import {
  createConsoleStatusChangeProcessor,
  type ProjectItemReadOutcome,
} from './consoleStatusChangeProcessor';
import {
  createConsoleStatusWatch,
  startConsoleStatusWatch,
  type ConsoleStatusWatchDeps,
} from './consoleStatusWatch';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';
import { createConsoleListsRewriteQueue } from './consoleListsRewriteQueue';

type Cache = Pick<
  ProjectIssuesCacheRepository,
  | 'read'
  | 'readProject'
  | 'replaceIssue'
  | 'removeIssueByItemId'
  | 'patchIssueFields'
>;

export type ConsoleStatusChangeWiringOptions = {
  dashboardProjectNames: string[];
  dashboardProjectUrls?: Record<string, string> | null;
  consoleProjectRepositories?: ConsoleProjectRepositories | null;
  dashboardProjectConfigDirectory?: string | null;
  consoleDataOutputDir: string;
  resolveGithubToken?: ConsoleGithubTokenResolver | null;
  resolveIssueRepository?: ((url: string) => IssueRepository) | null;
  resolveProject?:
    ((pjcode: string) => Promise<{ project: Project } | null>) | null;
  resolveProjectRepository?: ConsoleProjectRepositoryResolver | null;
  isPjcodeConfigured?: ((pjcode: string) => boolean) | null;
  projectIssuesCacheRepositoryResolver?: ((pjcode: string) => ReadCache) | null;
  updateProjectCacheEntry?: ((pjcode: string, project: Project) => void) | null;
  hasOpenListStream?: (pjcode: string) => boolean;
  statusWatchFetch?: typeof fetch;
  log?: (message: string) => void;
};

type ReadCache = Pick<ProjectIssuesCacheRepository, 'read'>;

const isWritableCache = (cache: ReadCache): cache is Cache =>
  'readProject' in cache &&
  'replaceIssue' in cache &&
  'removeIssueByItemId' in cache &&
  'patchIssueFields' in cache;

const configured = (
  options: ConsoleStatusChangeWiringOptions,
  pjcode: string,
): boolean => options.isPjcodeConfigured?.(pjcode) ?? true;

type ItemOutcomeReader = IssueRepository & {
  readProjectItemOutcomesByIds: (
    projectId: string,
    itemIds: string[],
    onRequest: () => void,
  ) => Promise<ProjectItemReadOutcome[]>;
};

const isItemOutcomeReader = (
  repository: IssueRepository,
): repository is ItemOutcomeReader =>
  'readProjectItemOutcomesByIds' in repository &&
  typeof repository.readProjectItemOutcomesByIds === 'function';

type ReadStamp = { startedAt: number; sequence: number };
let readSequence = 0;
const startRead = (): ReadStamp => ({
  startedAt: Date.now(),
  sequence: ++readSequence,
});

export const createConsoleStatusChangeWiring = (
  options: ConsoleStatusChangeWiringOptions,
): {
  processor: ReturnType<typeof createConsoleStatusChangeProcessor>;
  watch: ReturnType<typeof createConsoleStatusWatch>;
  startWatch: () => () => void;
} => {
  const cacheFor = (pjcode: string): Cache | null => {
    if (!configured(options, pjcode)) return null;
    const cache = options.projectIssuesCacheRepositoryResolver?.(pjcode);
    return cache !== undefined && isWritableCache(cache) ? cache : null;
  };
  const projectFor = async (pjcode: string): Promise<Project | null> =>
    (await options.resolveProject?.(pjcode))?.project ?? null;
  const resolvePjcodeOfUrl = async (url: string): Promise<string | null> => {
    for (const pjcode of options.dashboardProjectNames) {
      const project = await projectFor(pjcode);
      const cache = cacheFor(pjcode);
      if (project !== null && cache !== null) {
        const cached = await cache.read(project.id);
        if (cached?.issues.some((issue) => issue.url === url)) return pjcode;
      }
    }
    const reference = extractRepositoryReference(url);
    if (reference === null || options.dashboardProjectUrls == null) return null;
    return createConsoleRepositoryProjectNameResolver(
      options.dashboardProjectUrls,
      options.consoleProjectRepositories ?? null,
    )(reference.owner, reference.repo);
  };
  const readTimes = new WeakMap<Issue, ReadStamp>();
  const readIssue = async (
    pjcode: string,
    url: string,
    onRequest: () => void,
  ): Promise<Issue | null> => {
    const project = await projectFor(pjcode);
    const repository = options.resolveIssueRepository?.(url);
    if (project === null || repository === undefined)
      throw new Error(`issue repository is not configured for ${pjcode}`);
    const started = startRead();
    const issue = await repository.getIssueByUrl(url, {
      bypassCache: true,
      projectId: project.id,
      onRequest,
    });
    if (issue !== null) readTimes.set(issue, started);
    return issue;
  };
  const itemReads = new Map<
    string,
    Map<string, { stamp: ReadStamp; snapshot: string }>
  >();
  const itemWriteTails = new Map<string, Promise<void>>();
  const replaceIssueSnapshot = (
    pjcode: string,
    cache: Cache,
    projectId: string,
    issue: Issue,
  ): Promise<void> => {
    const key = JSON.stringify([pjcode, issue.itemId]);
    const run = (itemWriteTails.get(key) ?? Promise.resolve()).then(
      async () => {
        const stamp = readTimes.get(issue);
        const reads =
          itemReads.get(pjcode) ??
          new Map<string, { stamp: ReadStamp; snapshot: string }>();
        itemReads.set(pjcode, reads);
        const stored = reads.get(issue.itemId);
        if (
          stamp !== undefined &&
          stored !== undefined &&
          stored.stamp.sequence > stamp.sequence
        )
          return;
        await cache.replaceIssue(projectId, issue, 'deferred');
        if (stamp !== undefined)
          reads.set(issue.itemId, {
            stamp,
            snapshot: JSON.stringify(issue),
          });
      },
    );
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    itemWriteTails.set(key, settled);
    void settled.then(() => {
      if (itemWriteTails.get(key) === settled) itemWriteTails.delete(key);
    });
    return run;
  };
  const resolvePjcodeOfProjectId = async (
    projectId: string,
  ): Promise<string | null> => {
    for (const pjcode of options.dashboardProjectNames) {
      if (!configured(options, pjcode)) continue;
      if ((await projectFor(pjcode))?.id === projectId) return pjcode;
    }
    return null;
  };
  const readProjectItems = async (
    pjcode: string,
    projectId: string,
    itemIds: string[],
    onRequest: () => void,
  ): Promise<ProjectItemReadOutcome[]> => {
    const project = await projectFor(pjcode);
    const owner = project === null ? null : extractProjectOwner(project.url);
    const repository =
      owner === null
        ? undefined
        : options.resolveIssueRepository?.(
            `https://github.com/${owner}/${owner}/issues/0`,
          );
    if (repository === undefined || !isItemOutcomeReader(repository))
      throw new Error(`issue repository cannot read items of ${pjcode}`);
    const started = startRead();
    const outcomes = await repository.readProjectItemOutcomesByIds(
      projectId,
      itemIds,
      onRequest,
    );
    for (const outcome of outcomes)
      if (outcome.outcome === 'issue') readTimes.set(outcome.issue, started);
    return outcomes;
  };
  const writeProjectItem = async (
    pjcode: string,
    itemId: string,
    issue: Issue | null,
  ): Promise<void> => {
    const project = await projectFor(pjcode);
    const cache = cacheFor(pjcode);
    if (project === null || cache === null) return;
    if (issue === null) {
      await cache.removeIssueByItemId(project.id, itemId, 'deferred');
      return;
    }
    await replaceIssueSnapshot(pjcode, cache, project.id, issue);
  };
  const writeIssue = async (
    pjcode: string,
    url: string,
    issue: Issue | null,
  ): Promise<void> => {
    const project = await projectFor(pjcode);
    const cache = cacheFor(pjcode);
    if (project === null || cache === null) return;
    const cached = await cache.read(project.id);
    if (cached === null) return;
    const previous = cached.issues.find((item) => item.url === url);
    if (issue === null) {
      if (previous !== undefined)
        await cache.removeIssueByItemId(
          project.id,
          previous.itemId,
          'deferred',
        );
      return;
    }
    await replaceIssueSnapshot(pjcode, cache, project.id, issue);
  };
  const cachedProjects = new Map<string, Project>();
  const rebuild = createConsoleListsRebuilder({
    consoleDataOutputDir: options.consoleDataOutputDir,
    consoleProjectConfigDirectory:
      options.dashboardProjectConfigDirectory ?? null,
    resolveProjectRepository: (projectUrl) => {
      const cachedProject = cachedProjects.get(projectUrl);
      if (cachedProject !== undefined)
        return {
          getProject: async () =>
            cachedProject.status.fieldId.length > 0 &&
            cachedProject.status.statuses.length > 0
              ? cachedProject
              : null,
          updateStoryList: async () => [],
        };
      if (
        options.resolveProjectRepository === null ||
        options.resolveProjectRepository === undefined
      )
        throw new Error('project repository is not configured');
      return options.resolveProjectRepository(projectUrl);
    },
    resolveIssueRepository: (url) => {
      if (
        options.resolveIssueRepository === null ||
        options.resolveIssueRepository === undefined
      )
        throw new Error('issue repository is not configured');
      return options.resolveIssueRepository(url);
    },
    updateProjectCacheEntry: options.updateProjectCacheEntry ?? null,
  });
  const rewriteLists = async (pjcode: string): Promise<'wrote' | 'skipped'> => {
    const project = await projectFor(pjcode);
    const cache = cacheFor(pjcode);
    if (project === null || cache === null) return 'skipped';
    const cached = await cache.read(project.id);
    if (
      cached === null ||
      cached.project.status.fieldId.length === 0 ||
      cached.project.status.statuses.length === 0
    )
      return 'skipped';
    cachedProjects.set(cached.project.url, cached.project);
    await rebuild(pjcode, cached.project, {
      refreshIssues: false,
      refreshCachedList: true,
      itemReadStartedAt: Object.fromEntries(
        cached.issues.flatMap((issue) => {
          const read = itemReads.get(pjcode)?.get(issue.itemId);
          return read !== undefined && read.snapshot === JSON.stringify(issue)
            ? [[issue.itemId, read.stamp.startedAt]]
            : [];
        }),
      ),
    });
    return 'wrote';
  };
  const rateLimitPause = createConsoleGithubRateLimitPause(Date.now);
  const rewriteQueue = createConsoleListsRewriteQueue(rewriteLists, {
    log: options.log ?? console.log,
  });
  const processor = createConsoleStatusChangeProcessor({
    resolvePjcodeOfUrl,
    readIssue,
    writeIssue,
    resolvePjcodeOfProjectId,
    readProjectItems,
    writeProjectItem,
    rewriteLists: rewriteQueue.rewrite,
    rateLimitPause,
    log: options.log ?? console.log,
    now: Date.now,
  });
  const watchDeps: ConsoleStatusWatchDeps = {
    listPjcodes: () =>
      options.dashboardProjectNames.filter((pjcode) =>
        configured(options, pjcode),
      ),
    hasOpenPage: (pjcode) => options.hasOpenListStream?.(pjcode) ?? false,
    resolveWatchTarget: async (pjcode) => {
      const project = await projectFor(pjcode);
      const tokenResolver = options.resolveGithubToken;
      const owner = project === null ? null : extractProjectOwner(project.url);
      if (
        project === null ||
        owner === null ||
        tokenResolver === null ||
        tokenResolver === undefined
      )
        return null;
      const cached = await cacheFor(pjcode)?.readProject(project.id);
      if (
        cached === null ||
        cached === undefined ||
        cached.status.fieldId.length === 0 ||
        cached.status.statuses.length === 0
      )
        return null;
      return {
        projectUrl: cached.url,
        statusFieldId: cached.status.fieldId,
        token: tokenResolver(owner),
      };
    },
    readCachedItems: async (pjcode) => {
      const project = await projectFor(pjcode);
      const cached =
        project === null ? null : await cacheFor(pjcode)?.read(project.id);
      return (
        cached?.issues.map((issue) => ({
          url: issue.url,
          itemId: issue.itemId,
          status: issue.status,
          isClosed: issue.isClosed,
        })) ?? null
      );
    },
    applyStatus: async (pjcode, url, status) => {
      const project = await projectFor(pjcode);
      const cached =
        project === null ? null : await cacheFor(pjcode)?.read(project.id);
      const issue = cached?.issues.find((item) => item.url === url);
      if (project !== null && issue !== undefined)
        await cacheFor(pjcode)?.patchIssueFields(
          project.id,
          issue.itemId,
          {
            status,
          },
          'deferred',
        );
    },
    rewriteLists: rewriteQueue.rewrite,
    hasFailedRewrite: rewriteQueue.hasFailedRewrite,
    rereadUrls: (urls) => processor.submit(urls, 'watch'),
    rateLimitPause,
    fetch: options.statusWatchFetch ?? fetch,
    log: options.log ?? console.log,
    now: Date.now,
  };
  const watch = createConsoleStatusWatch(watchDeps);
  return {
    processor,
    watch,
    startWatch: () => startConsoleStatusWatch(watchDeps),
  };
};
