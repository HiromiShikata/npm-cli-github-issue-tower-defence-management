import { parseConsoleProjectReadmeConfig } from './consoleProjectReadmeConfig';

describe('parseConsoleProjectReadmeConfig', () => {
  it.each([
    {
      name: 'parses the maximum preparing issues count',
      readme:
        '<details>\n<summary>config</summary>\nmaximumPreparingIssuesCount: 15\n</details>',
      expected: { maximumPreparingIssuesCount: 15 },
    },
    {
      name: 'returns an empty config without a maximum',
      readme:
        '<details>\n<summary>config</summary>\nmanager: alice\n</details>',
      expected: {},
    },
  ])('$name', ({ readme, expected }) => {
    expect(parseConsoleProjectReadmeConfig(readme)).toEqual(expected);
  });

  it('returns an empty config when the config section is absent', () => {
    expect(parseConsoleProjectReadmeConfig('# Project')).toEqual({});
  });

  it('throws on invalid YAML and names the project URL', () => {
    expect(() =>
      parseConsoleProjectReadmeConfig(
        '<details>\n<summary>config</summary>\ninvalid: [unclosed\n</details>',
        'https://github.com/users/owner/projects/1',
      ),
    ).toThrow('project URL: https://github.com/users/owner/projects/1');
  });
});
