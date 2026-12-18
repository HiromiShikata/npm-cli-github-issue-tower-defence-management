export type ConsoleMarkdownImageFrameProps = {
  status: 'loading' | 'failed';
  src: string;
  alt: string;
  onRetry?: () => void;
};

const ConsoleMarkdownImageWarningIcon = () => (
  <svg
    aria-hidden="true"
    className="console-markdown-image-warning-icon"
    viewBox="0 0 24 24"
  >
    <path d="M12 3 2.5 20h19L12 3Z" />
    <path d="M12 9v5m0 3v.01" />
  </svg>
);

export const ConsoleMarkdownImageFrame = ({
  status,
  src,
  alt,
  onRetry,
}: ConsoleMarkdownImageFrameProps) => {
  const content = (
    <>
      {status === 'loading' ? (
        <div className="console-markdown-image-spinner" />
      ) : (
        <ConsoleMarkdownImageWarningIcon />
      )}
      <span className="console-markdown-image-label">
        {status === 'loading' ? '読み込み中' : '読み込み失敗 ・ 開く ↗'}
      </span>
      {alt !== '' && <span className="console-markdown-image-alt">{alt}</span>}
    </>
  );

  if (status === 'failed') {
    return (
      <div
        className="console-markdown-image-frame console-markdown-image-frame--failed"
        data-status={status}
        data-testid="console-markdown-image-frame"
      >
        <a
          className="console-markdown-image-frame-link"
          href={src}
          rel="noopener noreferrer"
          target="_blank"
        >
          {content}
        </a>
        <button
          className="console-markdown-image-retry"
          type="button"
          aria-label="画像の読み込みを再試行"
          onClick={onRetry}
        >
          再試行
        </button>
      </div>
    );
  }

  return (
    <div
      className="console-markdown-image-frame"
      data-status={status}
      data-testid="console-markdown-image-frame"
    >
      {content}
    </div>
  );
};
