export type CreatedTaskNotice = {
  projectItemId: string;
  createdIssueUrl: string;
};

export type LocalCreatedTaskNoticeRepository = {
  save: (pjcode: string, notice: CreatedTaskNotice) => Promise<void>;
  listByProjectItem: (
    pjcode: string,
    projectItemId: string,
  ) => Promise<CreatedTaskNotice[]>;
  deleteByProjectItem: (pjcode: string, projectItemId: string) => Promise<void>;
};
