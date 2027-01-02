import { test } from '@playwright/test';
import {
  runBlockedSyncWriteClickScenario,
  runHeldWritePressScenario,
  runPlainPressScenario,
  runPostReloadPressScenario,
  runStoryDocumentHeightScenario,
  runUntimedPressScenario,
} from './consoleStoryReorderScenarios';

test('plain presses stay under 100 ms without CPU throttling', async ({
  page,
  context,
}) => {
  await runPlainPressScenario({ page, context }, false);
});

test('story reorder under 4x CPU throttling keeps every click handler under 100 ms', async ({
  page,
  context,
}) => {
  await runPlainPressScenario({ page, context }, true);
});

test('presses during held writes stay under 100 ms without CPU throttling', async ({
  page,
  context,
}) => {
  await runHeldWritePressScenario({ page, context }, false);
});

test('story reorder during held writes under 4x CPU throttling keeps every click handler under 100 ms', async ({
  page,
  context,
}) => {
  await runHeldWritePressScenario({ page, context }, true);
});

test('presses after reload stay under 100 ms without CPU throttling', async ({
  page,
  context,
}) => {
  await runPostReloadPressScenario({ page, context }, false);
});

test('story reorder after reload under 4x CPU throttling keeps every click handler under 100 ms', async ({
  page,
  context,
}) => {
  await runPostReloadPressScenario({ page, context }, true);
});

test('untimed presses keep moving the story one row up in the bare browser', async ({
  page,
}) => {
  await runUntimedPressScenario({ page });
});

test('a move-up click resolves while its synchronous write is still blocked', async ({
  page,
}) => {
  await runBlockedSyncWriteClickScenario({ page });
});

test('keeps the story document height stable while skipping off-screen rows', async ({
  page,
}) => {
  await runStoryDocumentHeightScenario({ page });
});
