import { act, renderHook } from '@testing-library/react';
import * as consoleApi from '../lib/consoleApi';
import { useConsoleProjectList } from './useConsoleProjectList';
import { useConsoleProjectSettings } from './useConsoleProjectSettings';

jest.mock('../lib/consoleApi', () => ({
  ...jest.requireActual('../lib/consoleApi'),
  fetchProjectList: jest.fn(),
  fetchProjectReadmeConfig: jest.fn(),
  postProjectMaxPreparingUpdate: jest.fn(),
}));

const fetchProjectListMock = consoleApi.fetchProjectList as jest.MockedFunction<
  typeof consoleApi.fetchProjectList
>;

const fetchMock = consoleApi.fetchProjectReadmeConfig as jest.MockedFunction<
  typeof consoleApi.fetchProjectReadmeConfig
>;

beforeEach(() => {
  window.history.replaceState({}, '', '/projects/acme/prs#settings');
  localStorage.clear();
  fetchProjectListMock.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation(() => new Promise(() => undefined));
});

afterEach(() => {
  window.history.replaceState({}, '', '/');
  jest.clearAllMocks();
});

describe('useConsoleProjectSettings when the project list arrives after the dialog opened', () => {
  it.each([
    {
      name: 'the project-list request fails while offline',
      fetchProjectList: (): Promise<consoleApi.ProjectListResponse> =>
        Promise.reject(new TypeError('Failed to fetch')),
    },
    {
      name: 'the project-list request never resolves',
      fetchProjectList: (): Promise<consoleApi.ProjectListResponse> =>
        new Promise(() => undefined),
    },
  ])(
    'shows stored values from the #settings URL when $name',
    async ({ fetchProjectList }) => {
      localStorage.setItem(
        'console-project-settings',
        JSON.stringify({ acme: 3 }),
      );
      fetchProjectListMock.mockImplementation(fetchProjectList);

      const { result } = renderHook(() => {
        const projectList = useConsoleProjectList(false, false);
        const settings = useConsoleProjectSettings(projectList.pjcodes);
        return { projectList, settings };
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.settings.inputValues).toMatchObject({ acme: '3' });
    },
  );

  it('fills stored values for projects that arrive after the dialog opened from the #settings URL', () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 3, beta: 4 }),
    );
    const { result, rerender } = renderHook(
      ({ pjcodes }: { pjcodes: string[] }) =>
        useConsoleProjectSettings(pjcodes),
      { initialProps: { pjcodes: [] as string[] } },
    );
    expect(result.current.isOpen).toBe(true);

    rerender({ pjcodes: ['acme', 'beta'] });

    expect(result.current.inputValues).toEqual({ acme: '3', beta: '4' });
  });

  it('does not overwrite a value the user typed before the project list arrived', () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ acme: 3 }),
    );
    const { result, rerender } = renderHook(
      ({ pjcodes }: { pjcodes: string[] }) =>
        useConsoleProjectSettings(pjcodes),
      { initialProps: { pjcodes: [] as string[] } },
    );
    act(() => result.current.changeInput('acme', '9'));

    rerender({ pjcodes: ['acme'] });

    expect(result.current.inputValues).toEqual({ acme: '9' });
  });

  it('fills an empty late project from the server value and keeps a displayed stored value', async () => {
    localStorage.setItem(
      'console-project-settings',
      JSON.stringify({ beta: 4 }),
    );
    fetchMock.mockImplementation(async (pjcode: string) => ({
      maximumPreparingIssuesCount: pjcode === 'acme' ? 5 : 7,
    }));
    const { result, rerender } = renderHook(
      ({ pjcodes }: { pjcodes: string[] }) =>
        useConsoleProjectSettings(pjcodes),
      { initialProps: { pjcodes: [] as string[] } },
    );

    rerender({ pjcodes: ['acme', 'beta'] });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.inputValues).toEqual({ acme: '5', beta: '4' });
  });
});
