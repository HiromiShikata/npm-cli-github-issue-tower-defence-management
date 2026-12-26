import {
  applyHeldSlotAvailableWidth,
  HELD_SLOT_AVAILABLE_WIDTH_PROPERTY,
  measureHeldSlotAvailableWidthPx,
} from './useConsoleHeldSlotAvailableWidth';

type Box = { left: number; top: number; width: number; height: number };

const toRect = (box: Box): DOMRect =>
  ({
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
    right: box.left + box.width,
    bottom: box.top + box.height,
    toJSON: () => ({}),
  }) as DOMRect;

const stubBox = (element: HTMLElement, box: Box) => {
  element.getBoundingClientRect = () => toRect(box);
};

const buildBar = (input: {
  barWidth: number;
  controls: Box[];
  heldSlotButton?: Box;
  versionSelector?: Box;
  nonClickable?: Box;
}): HTMLElement => {
  const bar = document.createElement('div');
  bar.className = 'console-tabbar-top';
  stubBox(bar, { left: 0, top: 0, width: input.barWidth, height: 70 });
  document.body.appendChild(bar);
  input.controls.forEach((box) => {
    const control = document.createElement('button');
    bar.appendChild(control);
    stubBox(control, box);
  });
  if (input.nonClickable !== undefined) {
    const text = document.createElement('span');
    bar.appendChild(text);
    stubBox(text, input.nonClickable);
  }
  if (input.heldSlotButton !== undefined) {
    const slot = document.createElement('div');
    slot.className = 'console-tab-held-slot';
    bar.appendChild(slot);
    const button = document.createElement('button');
    slot.appendChild(button);
    stubBox(button, input.heldSlotButton);
  }
  if (input.versionSelector !== undefined) {
    const selector = document.createElement('div');
    selector.className = 'console-tab-version-selector';
    bar.appendChild(selector);
    const button = document.createElement('button');
    selector.appendChild(button);
    stubBox(selector, input.versionSelector);
    stubBox(button, input.versionSelector);
  }
  return bar;
};

describe('useConsoleHeldSlotAvailableWidth', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('measures the free width right of the rightmost clickable header control', () => {
    const cases: {
      name: string;
      input: Parameters<typeof buildBar>[0];
      expected: number;
    }[] = [
      {
        name: 'no clickable control leaves the whole bar minus both gaps',
        input: { barWidth: 360, controls: [] },
        expected: 352,
      },
      {
        name: 'the rightmost control sets the left bound',
        input: {
          barWidth: 360,
          controls: [
            { left: 76, top: 27, width: 48, height: 16 },
            { left: 287.5, top: 23, width: 23, height: 24 },
          ],
        },
        expected: 41.5,
      },
      {
        name: 'the version selector left edge sets the right bound',
        input: {
          barWidth: 360,
          controls: [{ left: 76, top: 27, width: 48, height: 16 }],
          versionSelector: { left: 296, top: 4, width: 56, height: 28 },
        },
        expected: 164,
      },
      {
        name: 'the version selector bound is measured at 412 px',
        input: {
          barWidth: 412,
          controls: [{ left: 100, top: 27, width: 48, height: 16 }],
          versionSelector: { left: 348, top: 4, width: 56, height: 28 },
        },
        expected: 192,
      },
      {
        name: 'the version selector bound is measured at 411 px',
        input: {
          barWidth: 411,
          controls: [{ left: 100, top: 27, width: 48, height: 16 }],
          versionSelector: { left: 347, top: 4, width: 56, height: 28 },
        },
        expected: 191,
      },
      {
        name: 'the version selector bound is measured at 1280 px',
        input: {
          barWidth: 1280,
          controls: [{ left: 600, top: 27, width: 48, height: 16 }],
          versionSelector: { left: 1216, top: 4, width: 56, height: 28 },
        },
        expected: 560,
      },
      {
        name: 'a control further left does not change the bound',
        input: {
          barWidth: 411,
          controls: [{ left: 148, top: 19, width: 36, height: 31 }],
        },
        expected: 219,
      },
      {
        name: 'a zero-size control is ignored',
        input: {
          barWidth: 360,
          controls: [{ left: 320, top: 20, width: 0, height: 0 }],
        },
        expected: 352,
      },
      {
        name: 'the held indicator own button is ignored',
        input: {
          barWidth: 360,
          controls: [{ left: 287.5, top: 23, width: 23, height: 24 }],
          heldSlotButton: { left: 300, top: 4, width: 56, height: 37 },
        },
        expected: 41.5,
      },
      {
        name: 'a non-clickable element does not set the bound',
        input: {
          barWidth: 360,
          controls: [],
          nonClickable: { left: 322, top: 19, width: 56, height: 31 },
        },
        expected: 352,
      },
      {
        name: 'a control reaching past the bar clamps the width to zero',
        input: {
          barWidth: 360,
          controls: [{ left: 340, top: 10, width: 40, height: 30 }],
        },
        expected: 0,
      },
    ];
    for (const testCase of cases) {
      const bar = buildBar(testCase.input);
      expect({
        name: testCase.name,
        width: measureHeldSlotAvailableWidthPx(bar),
      }).toEqual({ name: testCase.name, width: testCase.expected });
      document.body.innerHTML = '';
    }
  });

  it('sets the width variable and the tier flags from the measured width', () => {
    const cases: {
      name: string;
      barWidth: number;
      rightmostControlRight: number;
      expectedWidth: string | null;
      expectedTight: string | undefined;
      expectedNarrow: string | undefined;
    }[] = [
      {
        name: 'roomy: 200 px free',
        barWidth: 360,
        rightmostControlRight: 152,
        expectedWidth: '200px',
        expectedTight: undefined,
        expectedNarrow: undefined,
      },
      {
        name: 'tight: 92 px free',
        barWidth: 411,
        rightmostControlRight: 311,
        expectedWidth: '92px',
        expectedTight: 'true',
        expectedNarrow: undefined,
      },
      {
        name: 'narrow: 41 px free',
        barWidth: 360,
        rightmostControlRight: 311,
        expectedWidth: '41px',
        expectedTight: 'true',
        expectedNarrow: 'true',
      },
    ];
    for (const testCase of cases) {
      const bar = buildBar({
        barWidth: testCase.barWidth,
        controls: [
          {
            left: testCase.rightmostControlRight - 20,
            top: 20,
            width: 20,
            height: 20,
          },
        ],
      });
      applyHeldSlotAvailableWidth(bar);
      expect({
        name: testCase.name,
        width: bar.style.getPropertyValue(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY),
        tight: bar.dataset.heldSlotTight,
        narrow: bar.dataset.heldSlotNarrow,
      }).toEqual({
        name: testCase.name,
        width: testCase.expectedWidth ?? '',
        tight: testCase.expectedTight,
        narrow: testCase.expectedNarrow,
      });
      document.body.innerHTML = '';
    }
  });

  it('removes the width variable and tier flags when the bar has no layout width', () => {
    const bar = buildBar({ barWidth: 0, controls: [] });
    bar.style.setProperty(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY, '41px');
    bar.dataset.heldSlotTight = 'true';
    bar.dataset.heldSlotNarrow = 'true';
    applyHeldSlotAvailableWidth(bar);
    expect(bar.style.getPropertyValue(HELD_SLOT_AVAILABLE_WIDTH_PROPERTY)).toBe(
      '',
    );
    expect(bar.dataset.heldSlotTight).toBeUndefined();
    expect(bar.dataset.heldSlotNarrow).toBeUndefined();
    expect(bar.dataset.heldSlotPlacement).toBeUndefined();
  });

  it('sets placement from the measured width when a held slot is present', () => {
    const cases = [
      {
        rightmostControlRight: 311,
        expectedPlacement: 'tab-row',
      },
      {
        rightmostControlRight: 152,
        expectedPlacement: 'top-row',
      },
    ];
    for (const testCase of cases) {
      const bar = buildBar({
        barWidth: 360,
        controls: [
          {
            left: testCase.rightmostControlRight - 20,
            top: 20,
            width: 20,
            height: 20,
          },
        ],
        heldSlotButton: { left: 0, top: 0, width: 1, height: 1 },
      });
      applyHeldSlotAvailableWidth(bar);
      expect(bar.dataset.heldSlotPlacement).toBe(testCase.expectedPlacement);
      document.body.innerHTML = '';
    }
  });

  it('removes the placement attribute when no held slot is present', () => {
    const bar = buildBar({ barWidth: 360, controls: [] });
    bar.dataset.heldSlotPlacement = 'tab-row';
    applyHeldSlotAvailableWidth(bar);
    expect(bar.dataset.heldSlotPlacement).toBeUndefined();
  });
});
