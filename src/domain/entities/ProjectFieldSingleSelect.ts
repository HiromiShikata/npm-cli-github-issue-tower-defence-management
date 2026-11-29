import type { ProjectFieldSingleSelectOption } from './ProjectFieldSingleSelectOption';

export type ProjectFieldSingleSelect = {
  id: string;
  name: string;
  projectFieldType: 'single_select';
  options: ProjectFieldSingleSelectOption[];
};
