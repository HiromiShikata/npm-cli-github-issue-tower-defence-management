import { renderHook } from '@testing-library/react';
import { useConsoleProjectTimer } from './useConsoleProjectTimer';

describe('useConsoleProjectTimer storage failures', () => {
  it('still starts when sessionStorage access is denied', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage denied');
    });
    expect(() => renderHook(() => useConsoleProjectTimer('project'))).not.toThrow();
  });
});
