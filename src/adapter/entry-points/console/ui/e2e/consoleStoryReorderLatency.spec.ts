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

test('two move-up clicks stay within the action timeout while each synchronous write blocks for 3.5 s', async ({
  page,
}) => {
  await runBlockedSyncWriteClickScenario({ page });
});

test('keeps the story document height stable while skipping off-screen rows', async ({
  page,
}) => {
  await runStoryDocumentHeightScenario({ page });
});
