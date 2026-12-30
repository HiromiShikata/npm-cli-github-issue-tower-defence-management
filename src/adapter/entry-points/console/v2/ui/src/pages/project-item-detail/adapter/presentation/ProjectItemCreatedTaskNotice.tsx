export const ProjectItemCreatedTaskNotice = ({ url }: { url: string }) => (
  <span role="status">
    Task created:{' '}
    <a href={url} target="_blank" rel="noreferrer">
      {url}
    </a>
  </span>
);
