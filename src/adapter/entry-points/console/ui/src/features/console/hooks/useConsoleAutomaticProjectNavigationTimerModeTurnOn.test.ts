import { renderHook } from '@testing-library/react';
import { navigatePush } from '../lib/navigation';
import { useConsoleAutomaticProjectNavigation } from './useConsoleAutomaticProjectNavigation';

jest.mock('../lib/navigation', () => ({
  navigatePush: jest.fn(),
}));

type Props = {
  timerMode: boolean;
  isTimerExpired: (minutes: number) => boolean;
  prsCount: number;
  todoByHumanCount: number;
  pjcode: string | null;
  projectMinutes: Record<string, number>;
  explicitlySelectedPjcode: string | null;
  enqueueSequence: number;
};

const everyProjectHasTodoByHumanItems: Record<string, number> = {
  acme: 1,
  beta: 1,
};
const noAwaitingOwnerItems: Record<string, number> = {};
const pjcodes = ['acme', 'beta'];

const baseProps: Props = {
  timerMode: false,
  isTimerExpired: () => false,
  prsCount: 3,
  todoByHumanCount: 2,
  pjcode: 'acme',
  projectMinutes: { acme: 30, beta: 30 },
  explicitlySelectedPjcode: null,
  enqueueSequence: 0,
};

const renderNavigation = (initialProps: Props) =>
  renderHook(
    (props: Props) =>
      useConsoleAutomaticProjectNavigation(
        props.timerMode,
        props.isTimerExpired,
        props.prsCount,
        props.todoByHumanCount,
        props.pjcode,
        pjcodes,
        props.projectMinutes,
        true,
        true,
        false,
        false,
        props.explicitlySelectedPjcode,
        props.enqueueSequence,
        null,
        false,
        everyProjectHasTodoByHumanItems,
        noAwaitingOwnerItems,
      ),
    { initialProps },
  );

describe('useConsoleAutomaticProjectNavigation when timer mode turns on', () => {
  beforeEach(() => {
    (navigatePush as jest.Mock).mockClear();
  });

  it('stays on the displayed project when timer mode turns on and its minutes are 0', () => {
    const { rerender } = renderNavigation({
      ...baseProps,
      projectMinutes: { acme: 0, beta: 30 },
    });
    rerender({
      ...baseProps,
      timerMode: true,
      projectMinutes: { acme: 0, beta: 30 },
    });
    expect(navigatePush).not.toHaveBeenCalled();
  });

  it('stays on the displayed project when timer mode turns on and its remaining count is 0', () => {
    const { rerender } = renderNavigation({
      ...baseProps,
      prsCount: 0,
      todoByHumanCount: 0,
    });
    rerender({
      ...baseProps,
      timerMode: true,
      prsCount: 0,
      todoByHumanCount: 0,
    });
    expect(navigatePush).not.toHaveBeenCalled();
  });

  it('stays on the displayed project when an action was enqueued while timer mode was off and the timer has elapsed', () => {
    const { rerender } = renderNavigation(baseProps);
    rerender({ ...baseProps, enqueueSequence: 4 });
    rerender({
      ...baseProps,
      enqueueSequence: 4,
      timerMode: true,
      isTimerExpired: () => true,
    });
    expect(navigatePush).not.toHaveBeenCalled();
  });

  it('keeps withholding across re-renders until the owner acts', () => {
    const turnedOn: Props = {
      ...baseProps,
      timerMode: true,
      projectMinutes: { acme: 0, beta: 30 },
    };
    const { rerender } = renderNavigation({
      ...baseProps,
      projectMinutes: turnedOn.projectMinutes,
    });
    rerender(turnedOn);
    rerender({ ...turnedOn, prsCount: 0, todoByHumanCount: 0 });
    expect(navigatePush).not.toHaveBeenCalled();
  });

  it('applies the existing rules after the owner enqueues an action', () => {
    const turnedOn: Props = {
      ...baseProps,
      timerMode: true,
      projectMinutes: { acme: 0, beta: 30 },
    };
    const { rerender } = renderNavigation({
      ...baseProps,
      projectMinutes: turnedOn.projectMinutes,
    });
    rerender(turnedOn);
    rerender({ ...turnedOn, enqueueSequence: 1 });
    expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
  });

  it('applies the existing rules after the owner changes the project', () => {
    const turnedOn: Props = {
      ...baseProps,
      timerMode: true,
      projectMinutes: { acme: 30, beta: 0 },
    };
    const { rerender } = renderNavigation({
      ...baseProps,
      projectMinutes: turnedOn.projectMinutes,
    });
    rerender(turnedOn);
    expect(navigatePush).not.toHaveBeenCalled();
    rerender({ ...turnedOn, pjcode: 'beta', explicitlySelectedPjcode: 'beta' });
    expect(navigatePush).toHaveBeenCalledWith('/projects/acme/todo-by-human');
  });

  it('does not withhold when timer mode is already on at mount', () => {
    renderNavigation({
      ...baseProps,
      timerMode: true,
      projectMinutes: { acme: 0, beta: 30 },
    });
    expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
  });

  it('withholds again on a second turn-on after timer mode was switched off', () => {
    const minutes = { acme: 0, beta: 30 };
    const { rerender } = renderNavigation({
      ...baseProps,
      timerMode: true,
      projectMinutes: minutes,
    });
    (navigatePush as jest.Mock).mockClear();
    rerender({ ...baseProps, timerMode: false, projectMinutes: minutes });
    rerender({ ...baseProps, timerMode: true, projectMinutes: minutes });
    expect(navigatePush).not.toHaveBeenCalled();
  });
});
