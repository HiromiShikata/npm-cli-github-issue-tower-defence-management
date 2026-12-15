import { inboundAssigneeLoginOf } from './inboundAssigneeLogin';

describe('inboundAssigneeLoginOf', () => {
  it.each([
    { value: 'HiromiShikata', expected: 'HiromiShikata' },
    { value: '  HiromiShikata  ', expected: 'HiromiShikata' },
    { value: undefined },
    { value: null },
    { value: 42 },
    { value: '' },
    { value: '   ' },
  ])('handles manager value %#', ({ value, expected }) => {
    if (expected === undefined) {
      expect(() => inboundAssigneeLoginOf(value)).toThrow(
        new Error("config key 'manager' must be a non-blank GitHub login"),
      );
      return;
    }

    expect(inboundAssigneeLoginOf(value)).toBe(expected);
  });
});
