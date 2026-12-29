import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const DIFF_COMMENT_BODY = [
  'Fictional paragraph before the diff.',
  '',
  '```diff',
  '-3. Fictional removed line of text for the narrow width check',
  '+あいうえおかきくけこさしすせそたちつてと',
  ' Fictional unchanged line of text in the same block',
  '```',
  '',
  'Fictional paragraph after the diff.',
].join('\n');

test('shows a diff block in an expanded comment across the card width at 400 px', async ({
  browser,
}) => {
  const harness = await startConsoleE2eHarness({
    commentBody: DIFF_COMMENT_BODY,
  });
  const context = await browser.newContext({
    viewport: { width: 400, height: 800 },
  });
  try {
    const page = await context.newPage();
    await page.goto(harness.appUrl, { waitUntil: 'commit' });
    const rows = page.locator('.console-item-row');
    await expect(rows.first()).toBeVisible();
    await rows.first().click();
    const comment = page.locator('article.console-comment').first();
    await expect(comment).toContainText('Fictional paragraph after the diff.');
    await expect(comment).toHaveClass(/is-expanded/);
    const measured = await comment.evaluate((article) => {
      const style = getComputedStyle(article);
      const contentWidth =
        article.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      const pre = article.querySelector('pre') as HTMLElement;
      const findTextNode = (text: string): Text => {
        const walker = article.ownerDocument.createTreeWalker(
          article,
          NodeFilter.SHOW_TEXT,
        );
        let node = walker.nextNode();
        while (node !== null && !(node.textContent ?? '').includes(text)) {
          node = walker.nextNode();
        }
        return node as Text;
      };
      const rangeOf = (text: string): DOMRect => {
        const range = article.ownerDocument.createRange();
        range.selectNodeContents(findTextNode(text));
        return range.getBoundingClientRect();
      };
      const added = article.querySelector(
        '.console-markdown-diff-line-added',
      ) as HTMLElement;
      const removed = article.querySelector(
        '.console-markdown-diff-line-removed',
      ) as HTMLElement;
      return {
        contentWidth,
        contentRight:
          article.getBoundingClientRect().right -
          parseFloat(style.paddingRight),
        blockWidth: pre.getBoundingClientRect().width,
        blockInnerWidth: pre.clientWidth - 24,
        longLineTextWidth: rangeOf('あいうえおかきくけこさしすせそたちつてと')
          .width,
        afterTextRight: rangeOf('Fictional paragraph after the diff.').right,
        documentScrollWidth: article.ownerDocument.documentElement.scrollWidth,
        addedBackground: getComputedStyle(added).backgroundColor,
        removedBackground: getComputedStyle(removed).backgroundColor,
      };
    });
    expect
      .soft(measured.blockWidth, 'diff block spans the card content width')
      .toBeGreaterThanOrEqual(measured.contentWidth - 1);
    expect
      .soft(
        measured.longLineTextWidth,
        'a 20 full-width character line fits without scroll',
      )
      .toBeLessThanOrEqual(measured.blockInnerWidth);
    expect
      .soft(
        measured.afterTextRight,
        'text after the block stays inside the card',
      )
      .toBeLessThanOrEqual(measured.contentRight + 1);
    expect
      .soft(measured.documentScrollWidth, 'page does not overflow at 400 px')
      .toBeLessThanOrEqual(400);
    expect
      .soft(measured.addedBackground, 'added line is green')
      .toBe('rgba(46, 160, 67, 0.15)');
    expect
      .soft(measured.removedBackground, 'removed line is red')
      .toBe('rgba(248, 81, 73, 0.15)');
  } finally {
    await context.close();
    await harness.stop();
  }
});
