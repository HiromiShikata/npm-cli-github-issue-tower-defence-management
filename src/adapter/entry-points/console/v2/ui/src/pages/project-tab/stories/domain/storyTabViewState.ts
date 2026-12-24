export const STORY_TAB_ROW_FIELDS = [
  'story',
  'status',
  'dependedIssueUrl',
  'nextActionDate',
  'nextActionHour',
  'agent',
] as const;
export type StoryTabRowField = (typeof STORY_TAB_ROW_FIELDS)[number];
export const DEFAULT_STORY_TAB_ROW_FIELDS: StoryTabRowField[] = [
  'story',
  'status',
];
export type StoryTabViewState = {
  searchQuery: string;
  selectedStatuses: string[] | null;
  shownRowFields: StoryTabRowField[];
};

export const readStoryTabViewState = (urlSearch: string): StoryTabViewState => {
  const params = new URLSearchParams(urlSearch);
  const fields = params.has('shownStoryField')
    ? STORY_TAB_ROW_FIELDS.filter((field) =>
        params.getAll('shownStoryField').includes(field),
      )
    : [...DEFAULT_STORY_TAB_ROW_FIELDS];
  return {
    searchQuery: params.get('q') ?? '',
    selectedStatuses: params.has('status')
      ? params.getAll('status').filter((status) => status !== '')
      : null,
    shownRowFields: fields,
  };
};

export const writeStoryTabViewState = (
  urlSearch: string,
  state: StoryTabViewState,
): string => {
  const source = new URLSearchParams(urlSearch);
  const params = new URLSearchParams();
  if (source.has('tab')) params.set('tab', source.get('tab') ?? '');
  params.delete('q');
  params.delete('status');
  params.delete('shownStoryField');
  if (state.searchQuery !== '') params.set('q', state.searchQuery);
  if (state.selectedStatuses !== null) {
    if (state.selectedStatuses.length === 0) params.append('status', '');
    else
      for (const status of state.selectedStatuses)
        params.append('status', status);
  }
  if (
    state.shownRowFields.length !== DEFAULT_STORY_TAB_ROW_FIELDS.length ||
    !DEFAULT_STORY_TAB_ROW_FIELDS.every((field) =>
      state.shownRowFields.includes(field),
    )
  ) {
    if (state.shownRowFields.length === 0) params.append('shownStoryField', '');
    else
      for (const field of state.shownRowFields)
        params.append('shownStoryField', field);
  }
  const result = params.toString();
  return result === '' ? '' : `?${result}`;
};
