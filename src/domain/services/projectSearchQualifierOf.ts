export type ProjectBoardOwnerField = 'user' | 'organization';

export type ProjectBoard = {
  ownerField: ProjectBoardOwnerField;
  owner: string;
  number: number;
};

export const projectBoardOf = (projectUrl: string): ProjectBoard => {
  const match =
    /^https:\/\/github\.com\/(users|orgs)\/([^/]+)\/projects\/([0-9]+)$/.exec(
      projectUrl,
    );
  if (match === null)
    throw new Error('projectUrl must be a GitHub Project URL');
  return {
    ownerField: match[1] === 'users' ? 'user' : 'organization',
    owner: match[2],
    number: Number(match[3]),
  };
};

export const projectSearchQualifierOf = (projectUrl: string): string => {
  const board = projectBoardOf(projectUrl);
  return `project:${board.owner}/${board.number}`;
};
