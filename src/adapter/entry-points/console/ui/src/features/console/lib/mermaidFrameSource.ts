import { MERMAID_FRAME_PATH } from './mermaidFrameProtocol';

export const versionedMermaidFrameSource = (bundleVersion: string): string =>
  `${MERMAID_FRAME_PATH}?v=${encodeURIComponent(bundleVersion)}`;

export const MERMAID_FRAME_SOURCE = versionedMermaidFrameSource(
  __CONSOLE_BUNDLE_VERSION__,
);
