import ky from 'ky';
import { BaseGitHubRepository } from '../BaseGitHubRepository';
import { createActionMarkerLine } from '../../../domain/usecases/adapter-interfaces/IssueRepository';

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

    const response = await ky
      .get(url, {
        headers: {
          Authorization: `token ${this.ghToken}`,
          Accept: 'application/vnd.github.v3+json',
        },
      })
      .json<{
        items: {
          html_url: string;
          title: string;
          number: string;
        }[];
      }>();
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
    createdNotBeforeMs?: number;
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
    for (let page = 1; ; page += 1) {
      const params = new URLSearchParams({
        creator: query.creator,
        state: 'all',
        sort: 'created',
        direction: 'desc',
        per_page: '100',
        page: String(page),
      });
      const url = `https://api.github.com/repos/${encodeURIComponent(query.owner)}/${encodeURIComponent(query.repositoryName)}/issues?${params.toString()}`;
      const pageItems = await ky
        .get(url, {
          headers: {
            Authorization: `token ${this.ghToken}`,
            Accept: 'application/vnd.github.v3+json',
          },
        })
        .json<typeof items>();
      items.push(...pageItems);
      if (
        query.createdNotBeforeMs !== undefined &&
        pageItems.length > 0 &&
        Date.parse(pageItems[pageItems.length - 1].created_at) <
          query.createdNotBeforeMs
      ) {
        break;
      }
      if (
        query.createdNotBeforeMs !== undefined &&
        page > 1 &&
        pageItems.some(
          (item) =>
            item.pull_request === undefined &&
            item.title === query.title &&
            (item.body ?? '').includes(createActionMarkerLine(query.actionId)),
        )
      ) {
        break;
      }
      if (pageItems.length < 100) break;
    }
    const marker = createActionMarkerLine(query.actionId);
    return items
      .filter(
        (item) =>
          (query.createdNotBeforeMs === undefined ||
            Date.parse(item.created_at) >= query.createdNotBeforeMs) &&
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
    const response = await ky
      .get(url, {
        headers: {
          Authorization: `token ${this.ghToken}`,
          Accept: 'application/vnd.github.v3+json',
        },
      })
      .json<{
        items: {
          html_url: string;
          title: string;
          number: string;
        }[];
      }>();
    return response.items.map((item) => ({
      url: item.html_url,
      title: item.title,
      number: item.number,
    }));
  };
}
