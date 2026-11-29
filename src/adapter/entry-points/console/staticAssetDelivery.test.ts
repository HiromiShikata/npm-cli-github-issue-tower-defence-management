import { isContentHashedAssetPath } from './staticAssetDelivery';

describe('isContentHashedAssetPath', () => {
  it('returns the expected result for each asset path', () => {
    const cases = [
      { input: '/assets/index-DMpT3DM0.js', expected: true },
      { input: '/assets/index-C79F4qHC.css', expected: true },
      { input: '/assets/index-DMpT3DM0.js.map', expected: true },
      { input: '/assets/app.js', expected: false },
      { input: '/assets/mermaid-frame.js', expected: false },
      { input: '/assets/index-short.js', expected: false },
      { input: '/assets/index-1234567.js', expected: false },
      { input: '/assets/', expected: false },
      { input: '/index.html', expected: false },
      { input: '/', expected: false },
      { input: '/sw.js', expected: false },
      { input: '/manifest.webmanifest', expected: false },
      { input: 'index-DMpT3DM0.js', expected: false },
      { input: '/nested/assets/index-DMpT3DM0.js', expected: false },
    ];
    for (const { input, expected } of cases) {
      expect(Reflect.apply(isContentHashedAssetPath, undefined, [input])).toBe(
        expected,
      );
    }
  });
});
