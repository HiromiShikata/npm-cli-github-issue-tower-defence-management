import { useState } from 'react';
import { consoleAttachmentMediaUrl } from './ProjectItemMediaSource';

// GitHub does not provide captions for an attachment. This track holds no cues,
// so it shows no caption text and invents none.
const NO_CAPTIONS_TRACK_URL = 'data:text/vtt,WEBVTT';

export type ProjectItemAttachmentMediaProps = {
  url: string;
  itemUrl: string;
};

// A GitHub attachment that the browser can play is shown as a video. When the
// browser cannot play it, the attachment is shown as a link, as V1 does for a
// file that is not a video.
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
