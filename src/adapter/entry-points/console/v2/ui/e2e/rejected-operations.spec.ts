import { expect, type Page, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const projectCode = 'fictional-project';
const projectPath = `/v2/projects/${projectCode}/todo-by-human`;
const operationFailureTime = '2026-12-24T01:00:00.000Z';

const waitForLocalDatabase = async (page: Page) => {
  await page.waitForFunction(async () => {
    const databases = await indexedDB.databases();
    return databases.some(({ name }) => name === 'tdpm-console-v2');
  });
};

const seedLocalDatabase = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem('tdpm-console-v2-token', 'fictional-token');
  });
  await page.goto('./');
  await waitForLocalDatabase(page);
  await page.evaluate(
    async ({ seededProjectCode, failureTime }) => {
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
              'pendingOperations',
              'stories',
            ],
            'readwrite',
          );
          const pendingOperations =
            transaction.objectStore('pendingOperations');
          const pendingRequest = pendingOperations.getAll();
          pendingRequest.onsuccess = () => {
            pendingRequest.result
              .filter((row) => row.pjcode === seededProjectCode)
              .forEach((row) => {
                pendingOperations.delete([row.pjcode, row.operationId]);
              });
          };
          transaction.objectStore('projects').put({
            pjcode: seededProjectCode,
            name: 'Fictional Project',
            githubProjectUrl: 'https://github.com/example/fictitious',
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
            projectItemId: 'fictional-issue',
            kind: 'Issue',
            number: 42,
            title: 'Fictional issue',
            status: 'In Progress',
            storyOptionId: 'fictional-story',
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
          for (const operationId of [
            'rejected-resend-online',
            'rejected-discard-online',
            'rejected-resend-offline',
            'rejected-discard-offline',
          ])
            pendingOperations.put({
              pjcode: seededProjectCode,
              operationId,
              kind: 'Status',
              projectItemId: 'fictional-issue',
              valueJson: JSON.stringify({
                kind: 'Status',
                statusName: 'Preparation',
                commentBody: null,
              }),
              state: 'Rejected',
              attemptCount: 1,
              rejectionReason: `Reason for ${operationId}`,
              rejectedAt: failureTime,
              createdAt: '2026-12-24T00:00:00.000Z',
            });
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      });
    },
    { seededProjectCode: projectCode, failureTime: operationFailureTime },
  );
};

const routeItemDetail = async (page: Page) => {
  await page.route(
    `**/v2/api/projects/${projectCode}/items/fictional-issue/detail*`,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          projectItemId: 'fictional-issue',
          url: 'https://github.com/example/fictitious/issues/43',
          title: 'Fictional issue',
          body: '**Fictional issue body**',
          labels: ['fictional-issue-label'],
          state: 'open',
          stateReason: null,
          crossReferences: [],
          pullRequest: null,
          relatedPullRequests: [],
          issueOperationsEnabled: false,
          updatedAt: '2026-12-25T00:00:00.000Z',
          comments: [],
        }),
      });
    },
  );
};

const installDetailBlankingRecorder = async (page: Page) => {
  await page.evaluate(() => {
    const blanked: string[] = [];
    (
      window as Window & { detailBlankingRecords?: string[] }
    ).detailBlankingRecords = blanked;
    const record = () => {
      const text = document.body.textContent ?? '';
      for (const notice of [
        'Loading project item detail',
        'Item detail is not available',
        'Item not found',
      ]) {
        if (text.includes(notice)) blanked.push(notice);
      }
      if (!text.includes('Fictional issue body'))
        blanked.push('Fictional issue body missing');
    };
    new MutationObserver(record).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
};

const detailBlankingRecords = async (page: Page) =>
  page.evaluate(
    () =>
      (window as Window & { detailBlankingRecords?: string[] })
        .detailBlankingRecords ?? [],
  );

const installSubmitMeasurement = async (page: Page) => {
  await page.evaluate(() => {
    const measurements: number[] = [];
    (
      window as Window & { rejectedOperationMeasurements?: number[] }
    ).rejectedOperationMeasurements = measurements;
    const observer = new MutationObserver(() => {
      const start = (
        window as Window & { rejectedOperationMeasurementStart?: number }
      ).rejectedOperationMeasurementStart;
      const recordReflection = (measurementStart: number) => {
        measurements.push(performance.now() - measurementStart);
        delete (
          window as Window & { rejectedOperationMeasurementStart?: number }
        ).rejectedOperationMeasurementStart;
      };
      start !== undefined && recordReflection(start);
    });
    [
      document.querySelector('[role="dialog"]'),
      document.querySelector('[data-testid="rejected-operation-count"]'),
    ]
      .filter((target): target is Element => target !== null)
      .forEach((target) => {
        observer.observe(target, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      });
    const recordMeasurement = () => {
      (
        window as Window & { rejectedOperationMeasurementStart?: number }
      ).rejectedOperationMeasurementStart = performance.now();
    };
    document.addEventListener(
      'click',
      (event) => {
        event.target instanceof HTMLElement &&
          ['Resend', 'Discard'].includes(
            event.target.closest('button')?.textContent?.trim() ?? '',
          ) &&
          recordMeasurement();
      },
      { capture: true },
    );
  });
};

const latestMeasurement = async (page: Page) =>
  page.evaluate(
    () =>
      (
        window as Window & { rejectedOperationMeasurements?: number[] }
      ).rejectedOperationMeasurements?.at(-1) ?? Number.POSITIVE_INFINITY,
  );

test('manages rejected operations through the dialog online and offline', async ({
  context,
  page,
}) => {
  await seedLocalDatabase(page);
  await page.goto(projectPath);
  await expect(page.getByTestId('rejected-operation-count')).toContainText('4');
  await expect(
    page.getByRole('button', { name: /Rejected operations.*4/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Rejected operations.*0/ }),
  ).toHaveCount(0);

  await page.getByRole('button', { name: /Rejected operations.*4/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (4)' }),
  ).toBeVisible();
  await expect(dialog).toContainText('#42 Fictional issue');
  await expect(dialog).toContainText('Status');
  await expect(dialog).toContainText('Reason for rejected-resend-online');
  await expect(
    dialog.locator(`time[datetime="${operationFailureTime}"]`),
  ).toHaveCount(4);
  await expect(
    dialog.getByRole('button', { name: 'Resend', exact: true }),
  ).toHaveCount(4);
  await expect(
    dialog.getByRole('button', { name: 'Discard', exact: true }),
  ).toHaveCount(4);
  await installSubmitMeasurement(page);

  await dialog
    .getByRole('button', { name: 'Resend', exact: true })
    .first()
    .click();
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (3)' }),
  ).toBeVisible();
  await expect(page.getByTestId('rejected-operation-count')).toContainText('3');
  expect(await latestMeasurement(page)).toBeLessThan(50);

  await dialog
    .getByRole('button', { name: 'Discard', exact: true })
    .first()
    .click();
  await expect(page.getByTestId('rejected-operation-count')).toContainText('2');
  expect(await latestMeasurement(page)).toBeLessThan(50);

  await context.setOffline(true);
  await dialog
    .getByRole('button', { name: 'Resend', exact: true })
    .first()
    .click();
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (1)' }),
  ).toBeVisible();
  await expect(page.getByTestId('rejected-operation-count')).toContainText('1');
  expect(await latestMeasurement(page)).toBeLessThan(50);
  await dialog
    .getByRole('button', { name: 'Discard', exact: true })
    .first()
    .click();
  await expect(page.getByTestId('rejected-operation-count')).toHaveCount(0);
  expect(await latestMeasurement(page)).toBeLessThan(50);

  const dialogUrl = page.url();
  const dialogTab = await page
    .locator('nav[aria-label="Console tabs"]')
    .textContent();
  await dialog
    .getByRole('button', { name: 'Close rejected operations', exact: true })
    .click();
  await expect(page).toHaveURL(dialogUrl);
  await expect(page.locator('nav[aria-label="Console tabs"]')).toHaveText(
    dialogTab ?? '',
  );

  await context.setOffline(false);
  await page.reload();
  await expect(page.getByTestId('rejected-operation-count')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /Rejected operations/ }),
  ).toHaveCount(0);
});

test('resends from the dialog on an item detail page', async ({
  page,
  context,
}) => {
  await seedLocalDatabase(page);
  await routeItemDetail(page);
  await page.goto(`/v2/projects/${projectCode}/items/fictional-issue`);
  await page.getByRole('button', { name: /Rejected operations.*4/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (4)' }),
  ).toBeVisible();
  await expect(page.locator('body')).toContainText('Fictional issue body');
  await expect(page.locator('.console-detail-status-chip')).toHaveText(
    'In Progress',
  );
  await installDetailBlankingRecorder(page);
  await context.setOffline(true);
  await dialog
    .getByRole('button', { name: 'Resend', exact: true })
    .first()
    .click();
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (3)' }),
  ).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('rejected-operation-count')).toContainText('3');
  await expect(page.getByText('Loading project item detail')).toHaveCount(0);
  await expect(page.locator('body')).toContainText('Fictional issue body');
  await expect(page.locator('.console-detail-status-chip')).toHaveText(
    'Preparation',
  );
  expect(await detailBlankingRecords(page)).toEqual([]);
});

test('discards from the dialog on an item detail page', async ({ page }) => {
  await seedLocalDatabase(page);
  await routeItemDetail(page);
  await page.goto(`/v2/projects/${projectCode}/items/fictional-issue`);
  await page.getByRole('button', { name: /Rejected operations.*4/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (4)' }),
  ).toBeVisible();
  await expect(page.locator('body')).toContainText('Fictional issue body');
  await expect(page.locator('.console-detail-status-chip')).toHaveText(
    'In Progress',
  );
  await installDetailBlankingRecorder(page);
  await dialog
    .getByRole('button', { name: 'Discard', exact: true })
    .first()
    .click();
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (3)' }),
  ).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('rejected-operation-count')).toContainText('3');
  await expect(page.getByText('Loading project item detail')).toHaveCount(0);
  await expect(page.locator('body')).toContainText('Fictional issue body');
  await expect(page.locator('.console-detail-status-chip')).toHaveText(
    'In Progress',
  );
  expect(await detailBlankingRecords(page)).toEqual([]);
});

test('shows an alert when the operation is already gone from the device', async ({
  page,
}) => {
  await seedLocalDatabase(page);
  await page.goto(projectPath);
  await page.getByRole('button', { name: /Rejected operations.*4/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (4)' }),
  ).toBeVisible();
  await page.evaluate(
    async ({ seededProjectCode }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(
            ['pendingOperations'],
            'readwrite',
          );
          const store = transaction.objectStore('pendingOperations');
          const all = store.getAll();
          all.onsuccess = () => {
            all.result
              .filter((row) => row.pjcode === seededProjectCode)
              .forEach((row) => {
                store.delete([row.pjcode, row.operationId]);
              });
          };
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      });
    },
    { seededProjectCode: projectCode },
  );
  await dialog
    .getByRole('button', { name: 'Resend', exact: true })
    .first()
    .click();
  await expect(dialog.getByRole('alert')).toHaveText(
    'Could not change the operation.',
  );
  await expect(
    dialog.getByRole('heading', { name: 'Rejected operations (0)' }),
  ).toBeVisible();
});

test('shows an alert when the device store cannot be opened for the dialog', async ({
  page,
}) => {
  await seedLocalDatabase(page);
  await page.goto(projectPath);
  await expect(page.getByTestId('rejected-operation-count')).toContainText('4');
  await page.evaluate(() => {
    Object.defineProperty(indexedDB, 'open', {
      configurable: true,
      value: () => {
        throw new Error('open refused');
      },
    });
  });
  await page.getByRole('button', { name: /Rejected operations.*4/ }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(
    'Could not read the rejected operations.',
  );
});

test('shows an alert when the rejected operations cannot be read from the device', async ({
  page,
}) => {
  await seedLocalDatabase(page);
  await page.goto(projectPath);
  await expect(page.getByTestId('rejected-operation-count')).toContainText('4');
  await page.evaluate(() => {
    Object.defineProperty(IDBObjectStore.prototype, 'getAll', {
      configurable: true,
      value: () => {
        throw new Error('read refused');
      },
    });
  });
  await page.getByRole('button', { name: /Rejected operations.*4/ }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(
    'Could not read the rejected operations.',
  );
});
