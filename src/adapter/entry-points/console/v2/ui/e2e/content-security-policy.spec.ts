import { expect, type Page, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const projectCode = 'fictional-project';
const projectItemId = 'fictional-pull-request';
const detailUrl = `/v2/projects/${projectCode}/items/${projectItemId}?k=fictional-token`;

const waitForLocalDatabase = async (page: Page) => {
  await page.waitForFunction(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some(({ name }) => name === 'tdpm-console-v2')) return false;
    return new Promise<boolean>((resolve) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => {
        const database = request.result;
        const ready = database.objectStoreNames.contains('pendingOperations');
        database.close();
        resolve(ready);
      };
      request.onerror = () => resolve(false);
    });
  });
};

const seedLocalDatabase = async (
  page: Page,
  seededBody = '**Stored body text**',
) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem('tdpm-console-v2-token', 'fictional-token');
    localStorage.setItem(
      'tdpm-console-v2-comment-fold-settings',
      JSON.stringify({ oldestCount: 1, latestCount: 1 }),
    );
  });
  await page.goto('./');
  await waitForLocalDatabase(page);
  await page.evaluate(
    async ({ seededProjectCode, seededProjectItemId, seededBody }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(
            [
              'projects',
              'projectItems',
              'projectItemDetails',
              'comments',
              'pendingOperations',
              'stories',
            ],
            'readwrite',
          );
          const pendingOperations =
            transaction.objectStore('pendingOperations');
          const pendingRequest = pendingOperations.getAll();
          pendingRequest.onsuccess = () => {
            for (const row of pendingRequest.result) {
              if (row.pjcode === seededProjectCode) {
                pendingOperations.delete([row.pjcode, row.operationId]);
              }
            }
          };
          transaction.objectStore('projects').put({
            pjcode: seededProjectCode,
            name: 'Fictional Project',
            githubProjectUrl: 'https://github.com/example/fictitious',
            statusOptions: [
              { name: 'Awaiting Workspace', color: 'BLUE' },
              { name: 'In Tmux by human', color: 'GRAY' },
              { name: 'Todo by human', color: 'GRAY' },
            ],
            agentOptions: [{ name: 'fictional-agent', color: 'GRAY' }],
          });
          transaction.objectStore('stories').put({
            pjcode: seededProjectCode,
            storyOptionId: 'fictional-story',
            name: 'Fictional story',
            color: 'BLUE',
            description: 'Fictional story option',
            order: 0,
          });
          transaction.objectStore('projectItems').put({
            pjcode: seededProjectCode,
            projectItemId: seededProjectItemId,
            kind: 'PullRequest',
            number: 42,
            title: 'Fictional pull request',
            status: 'In Progress',
            storyOptionId: null,
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            updatedAt: '2026-12-25T00:00:00.000Z',
            isClosed: false,
            assigneeLogins: [],
            dependedIssueUrls: [],
            statusLabelTargetStatus: null,
            hasStatusLabelMismatch: false,
          });
          transaction.objectStore('projectItems').put({
            pjcode: seededProjectCode,
            projectItemId: 'fictional-issue',
            kind: 'Issue',
            number: 43,
            title: 'Fictional issue',
            status: 'In Progress',
            storyOptionId: null,
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            updatedAt: '2026-12-25T00:00:00.000Z',
            isClosed: false,
            assigneeLogins: [],
            dependedIssueUrls: [],
            statusLabelTargetStatus: null,
            hasStatusLabelMismatch: false,
          });
          transaction.objectStore('projectItemDetails').put({
            projectItemId: seededProjectItemId,
            title: 'Fictional pull request',
            body: seededBody,
            updatedAt: '2026-12-25T00:00:00.000Z',
            url: 'https://github.com/example/fictitious/pull/42',
            labels: ['fictional-label'],
            state: 'open',
            stateReason: null,
            crossReferences: [],
            pullRequest: {
              mergeStatus: null,
              files: [
                {
                  path: 'src/fictional.ts',
                  additions: 4,
                  deletions: 1,
                  status: 'modified',
                  patch: '@@ fictional @@',
                  rawUrl: null,
                },
              ],
              commits: [
                {
                  sha: 'fictional-sha',
                  message: 'Fictional commit',
                  author: 'fictional-author',
                  authoredAt: '2026-12-24T12:00:00.000Z',
                },
              ],
            },
            relatedPullRequests: [],
          });
          transaction.objectStore('projectItemDetails').put({
            projectItemId: 'fictional-issue',
            title: 'Fictional issue',
            body: '**Fictional issue body**',
            updatedAt: '2026-12-25T00:00:00.000Z',
            url: 'https://github.com/example/fictitious/issues/43',
            labels: ['fictional-issue-label'],
            state: 'open',
            stateReason: null,
            crossReferences: [],
            pullRequest: null,
            relatedPullRequests: [],
          });
          for (const [commentId, body, createdAt] of [
            [
              'fictional-comment-1',
              'Oldest fictional comment',
              '2026-12-24T01:00:00.000Z',
            ],
            [
              'fictional-comment-2',
              'Folded fictional comment',
              '2026-12-24T02:00:00.000Z',
            ],
            [
              'fictional-comment-3',
              'Latest fictional comment',
              '2026-12-24T03:00:00.000Z',
            ],
          ]) {
            transaction.objectStore('comments').put({
              projectItemId: seededProjectItemId,
              commentId,
              author: 'fictional-author',
              body,
              createdAt,
            });
          }
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      });
    },
    {
      seededProjectCode: projectCode,
      seededProjectItemId: projectItemId,
      seededBody,
    },
  );
};

import * as fs from 'node:fs';

const staticSource = fs.readFileSync(
  new URL('../../server/adapter/http/consoleV2UiStatic.ts', import.meta.url),
  'utf8',
);
const policyMatch = staticSource.match(
  /const consoleV2ContentSecurityPolicy =\s*"([^"]+)";/,
);
if (policyMatch === null) throw new Error('Production CSP was not found');
const productionPolicy = policyMatch[1];
const framePolicy =
  "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const markdownBody = [
  '<p style="color: red">Fictional styled text</p>',
  '',
  '```mermaid',
  'flowchart LR',
  '  A["Start"] --> B{"Check"}',
  '  B -->|yes| C["Done"]',
  '  B -->|no| D["Retry"]',
  '  D --> B',
  '```',
  '',
  '| left | center | right |',
  '| :--- | :---: | ---: |',
  '| a | b | c |',
  '',
  '```sh',
  'echo fictional',
  '```',
].join('\n');

test.use({ serviceWorkers: 'block' });

test('serves the production CSP without browser violations', async ({
  page,
}, testInfo) => {
  page.setDefaultTimeout(60_000);
  expect(productionPolicy).toContain("form-action 'self'");
  expect(productionPolicy).not.toContain("'unsafe-inline'");
  const violations: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) {
      violations.push(message.text());
    }
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/v2/api/')) return route.abort();
    if (url.pathname === '/mermaid-frame.html') {
      return route.fulfill({
        body: fs.readFileSync('../../ui-dist/mermaid-frame.html'),
        contentType: 'text/html',
        headers: { 'content-security-policy': framePolicy },
      });
    }
    if (url.pathname === '/assets/mermaid-frame.js') {
      return route.fulfill({
        body: fs.readFileSync('../../ui-dist/assets/mermaid-frame.js'),
        contentType: 'text/javascript',
        headers: {
          'access-control-allow-origin': '*',
          'cross-origin-resource-policy': 'cross-origin',
        },
      });
    }
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    return route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'content-security-policy': productionPolicy,
      },
    });
  });
  const viewports = [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 390, height: 844 },
  ];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await seedLocalDatabase(page, markdownBody);
    const listResponse = await page.goto(
      `/v2/projects/${projectCode}/todo-by-human?k=fictional-token`,
    );
    expect(listResponse?.headers()['content-security-policy']).toBe(
      productionPolicy,
    );
    await page.screenshot({
      path: testInfo.outputPath(`${viewport.name}-list.png`),
    });

    const detailResponse = await page.goto(detailUrl);
    expect(detailResponse?.headers()['content-security-policy']).toBe(
      productionPolicy,
    );
    await page
      .getByRole('button', { name: '▸ Description', exact: true })
      .click();
    await expect(
      page
        .locator('.console-markdown')
        .filter({ hasText: 'Fictional styled text' })
        .first(),
    ).toContainText('Fictional styled text');
    const markdown = page
      .locator('.console-markdown')
      .filter({ hasText: 'Fictional styled text' })
      .first();
    await expect(markdown.locator('table')).toBeVisible();
    await expect(markdown.locator('pre code')).toContainText('echo fictional');
    await page
      .getByRole('button', { name: 'Enlarge diagram' })
      .first()
      .waitFor();
    await page.screenshot({
      path: testInfo.outputPath(`${viewport.name}-detail.png`),
    });

    await page.getByRole('button', { name: 'Enlarge diagram' }).first().click();
    await expect(
      page.getByRole('dialog', { name: 'Enlarged diagram' }),
    ).toBeVisible();
    await expect(page.locator('.console-mermaid-modal-scale')).toHaveText(
      '100%',
    );
    await page.screenshot({
      path: testInfo.outputPath(`${viewport.name}-zoom100.png`),
    });
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(page.locator('.console-mermaid-modal-scale')).toHaveText(
      '200%',
    );
    await page.screenshot({
      path: testInfo.outputPath(`${viewport.name}-zoom200.png`),
    });
    await page.getByRole('button', { name: 'Close enlarged diagram' }).click();

    await page.locator('textarea').first().fill('fictional draft comment');
    await page.evaluate(async (seededProjectCode) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const transaction = request.result.transaction(
            'pendingOperations',
            'readwrite',
          );
          transaction.objectStore('pendingOperations').put({
            pjcode: seededProjectCode,
            operationId: 'fictional-rejected-operation',
            kind: 'Status',
            projectItemId: 'fictional-issue',
            valueJson: JSON.stringify({
              kind: 'Status',
              statusName: 'Preparation',
              commentBody: null,
            }),
            state: 'Rejected',
            attemptCount: 1,
            rejectionReason: 'Fictional rejection reason',
            rejectedAt: '2026-12-25T00:00:00.000Z',
            createdAt: '2026-12-24T00:00:00.000Z',
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        };
      });
    }, projectCode);
    await page.reload();
    const rejectedOperations = page.getByRole('button', {
      name: /Rejected operations \(/,
    });
    await rejectedOperations.waitFor();
    await rejectedOperations.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`${viewport.name}-rejected.png`),
    });
  }
  expect(violations).toEqual([]);
  await page.evaluate(() => document.body.setAttribute('style', 'color: red'));
  await expect
    .poll(
      () =>
        violations.filter((message) =>
          /Content Security Policy|Refused to/i.test(message),
        ).length,
    )
    .toBeGreaterThan(0);
});
