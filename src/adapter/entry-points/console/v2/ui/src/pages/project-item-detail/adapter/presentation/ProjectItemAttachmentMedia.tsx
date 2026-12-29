import { useState } from 'react';
import { consoleAttachmentMediaUrl } from './ProjectItemMediaSource';

const NO_CAPTIONS_TRACK_URL = 'data:text/vtt,WEBVTT';

export type ProjectItemAttachmentMediaProps = {
  url: string;
  itemUrl: string;
};

export const ProjectItemAttachmentMedia = ({
  url,
  itemUrl,
}: ProjectItemAttachmentMediaProps) => {
  const [playbackFailed, setPlaybackFailed] = useState(false);
  if (playbackFailed) {
    return (
      <a href={url} rel="noreferrer" target="_blank">
        {url}
      </a>
    );
  }
  return (
    <video
      className="console-markdown-video"
      controls
      onError={() => setPlaybackFailed(true)}
      preload="metadata"
      src={consoleAttachmentMediaUrl(url, itemUrl)}
    >
      <track
        kind="captions"
        label="No captions"
        src={NO_CAPTIONS_TRACK_URL}
        srcLang="und"
      />
    </video>
  );
};
