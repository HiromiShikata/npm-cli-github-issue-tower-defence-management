import { loadBundledMermaidApi } from './mermaidFrameBundledApi';
import { MERMAID_INITIALIZE_CONFIG } from './mermaidFrameLoader';

const mockMermaid = {
  initialize: jest.fn(),
  render: jest.fn(),
};

jest.mock('mermaid', () => ({
  __esModule: true,
  default: {
    initialize: (config: Record<string, unknown>) =>
      mockMermaid.initialize(config),
    render: (id: string, code: string) => mockMermaid.render(id, code),
  },
}));

describe('loadBundledMermaidApi', () => {
  beforeEach(() => {
    mockMermaid.initialize.mockClear();
    mockMermaid.render.mockReset();
  });

  it('initializes the bundled Mermaid with the console configuration without any network request', async () => {
    const api = await loadBundledMermaidApi();
    expect(mockMermaid.initialize).toHaveBeenCalledTimes(1);
    expect(mockMermaid.initialize).toHaveBeenCalledWith(
      MERMAID_INITIALIZE_CONFIG,
    );
    expect(MERMAID_INITIALIZE_CONFIG.securityLevel).toBe('strict');
    mockMermaid.render.mockResolvedValue({ svg: '<svg></svg>' });
    await expect(api.render('id-1', 'graph TD; A-->B;')).resolves.toEqual({
      svg: '<svg></svg>',
    });
    expect(mockMermaid.render).toHaveBeenCalledWith('id-1', 'graph TD; A-->B;');
  });
});
