import mermaid from 'mermaid';
import {
  MERMAID_INITIALIZE_CONFIG,
  type MermaidApi,
} from './mermaidFrameLoader';

export const loadBundledMermaidApi = (): Promise<MermaidApi> => {
  const bundledMermaid: MermaidApi = mermaid;
  bundledMermaid.initialize(MERMAID_INITIALIZE_CONFIG);
  return Promise.resolve(bundledMermaid);
};
