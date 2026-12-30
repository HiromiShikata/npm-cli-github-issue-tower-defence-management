import { rateLimitWaitKyOptions } from './githubRateLimitWaitPolicy';
import ky from 'ky';
import { BaseGitHubRepository } from '../BaseGitHubRepository';
import { createActionMarkerLine } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

const GITHUB_PAGE_PARAMETER_LIMIT = 100;

const nextPageUrlOfLinkHeader = (linkHeader: string | null): string | null => {
  if (linkHeader === null) return null;
  for (const linkEntry of linkHeader.split(',')) {
    const matched = /^\s*<([^>]+)>\s*;\s*rel="next"\s*$/.exec(linkEntry);
    if (matched !== null) return matched[1];
  }
  return null;
};

const pageNumberOfUrl = (url: string): number => {
  const page = new URL(url).searchParams.get('page');
  return page === null ? 0 : Number(page);
};

export class ApiV3IssueRepository extends BaseGitHubRepository {
  searchIssue = async (query: {
    owner: string;
    repositoryName: string;
    type?: 'issue' | 'pr';
    state?: 'open' | 'closed' | 'all';
    title?: string;
    createdFrom?: string;
    assignee?: string;
  }): Promise<
    {
      url: string;
      title: string;
      number: string;
    }[]
  > => {
    // example: curl -H "Authorization: token $GH_TOKEN"      -H "Accept: application/vnd.github.v3+json"      "https://api.github.com/search/issues?q=repo:$OWNER/$REPO+type:issue+state:open+in:title+'Maintain%20Kanban'&created=2024-05-08&assignee=HiromiShkata"
    let url = `https://api.github.com/search/issues?q=repo:${encodeURIComponent(query.owner)}/${encodeURIComponent(query.repositoryName)}`;
    if (query.type) {
      url += `+type:${query.type}`;
    }
    if (query.state) {
      url += `+state:${query.state}`;
    }
    if (query.title) {
      url += `+in:title+'${encodeURIComponent(query.title)}'`;
    }
    if (query.createdFrom) {
      url += `+created:>=${query.createdFrom}`;
    }
    if (query.assignee) {
      url += `+assignee:${encodeURIComponent(query.assignee)}`;
      url += `&assignee=${encodeURIComponent(query.assignee)}`;
    }

    const response = await this.withReadToken('core', (token) =>
      ky
        .get(url, {
          ...rateLimitWaitKyOptions(),
          headers: {
            Authorization: `token ${token}`,
            Accept: 'application/vnd.github.v3+json',
          },
        })
        .json<{
          items: {
            html_url: string;
            title: string;
            number: string;
          }[];
        }>(),
    );
    return response.items.map((item) => ({
      url: item.html_url,
      title: item.title,
      number: item.number,
    }));
  };
  listIssuesCreatedSince = async (query: {
    owner: string;
    repositoryName: string;
    creator: string;
    title: string;
    actionId: string;
    createdNotBeforeMs: number;
  }): Promise<
    {
      url: string;
      title: string;
      number: string;
      body: string;
      state?: string;
    }[]
  > => {
    const items: {
      html_url: string;
      title: string;
      number: number;
      body: string | null;
      state: string;
      created_at: string;
      pull_request?: unknown;
    }[] = [];
    const firstPageParams = new URLSearchParams({
      creator: query.creator,
      state: 'all',
      sort: 'created',
      direction: 'desc',
      per_page: '100',
      since: new Date(query.createdNotBeforeMs).toISOString(),
    });
    let pageUrl: string | null =
      `https://api.github.com/repos/${encodeURIComponent(query.owner)}/${encodeURIComponent(query.repositoryName)}/issues?${firstPageParams.toString()}`;
    while (pageUrl !== null) {
      const currentPageUrl: string = pageUrl;
      const response = await this.withReadToken('core', (token) =>
        ky.get(currentPageUrl, {
          ...rateLimitWaitKyOptions(),
          headers: {
            Authorization: `token ${token}`,
            Accept: 'application/vnd.github.v3+json',
          },
        }),
      );
      const nextPageUrl = nextPageUrlOfLinkHeader(response.headers.get('Link'));
      const pageItems = await response.json<typeof items>();
      items.push(...pageItems);
      if (
        pageItems.length === 0 ||
        Date.parse(pageItems[pageItems.length - 1].created_at) <
          query.createdNotBeforeMs
      ) {
        break;
      }
      if (
        nextPageUrl !== null &&
        pageNumberOfUrl(nextPageUrl) >= GITHUB_PAGE_PARAMETER_LIMIT
      ) {
        throw new Error(
          `Listing issues created by ${query.creator} in ${query.owner}/${query.repositoryName} exceeded the page limit: the next page URL ${nextPageUrl} requests page ${GITHUB_PAGE_PARAMETER_LIMIT} or later, which GitHub rejects for large datasets`,
        );
      }
      pageUrl = nextPageUrl;
    }
    const marker = createActionMarkerLine(query.actionId);
    return items
      .filter(
        (item) =>
          Date.parse(item.created_at) >= query.createdNotBeforeMs &&
          item.pull_request === undefined &&
          item.title === query.title &&
          (item.body ?? '').includes(marker),
      )
      .map((item) => ({
        url: item.html_url,
        title: item.title,
        number: String(item.number),
        body: item.body ?? '',
        state: item.state,
      }));
  };
  searchIssueByQuery = async (
    query: string,
  ): Promise<
    {
      url: string;
      title: string;
      number: string;
    }[]
  > => {
    const url = `https://api.github.com/search/issues?q=${query}`;
    const response = await this.withReadToken('core', (token) =>
      ky
        .get(url, {
          ...rateLimitWaitKyOptions(),
          headers: {
            Authorization: `token ${token}`,
            Accept: 'application/vnd.github.v3+json',
          },
        })
        .json<{
          items: {
            html_url: string;
            title: string;
            number: string;
          }[];
        }>(),
    );
    return response.items.map((item) => ({
      url: item.html_url,
      title: item.title,
      number: item.number,
    }));
  };
}
