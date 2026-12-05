import {
  evaluateGitHubActionsExpression,
  GitHubActionsContextValue,
} from './githubActionsExpressionEvaluator';

const context: Record<string, GitHubActionsContextValue> = {
  vars: { FLAG: 'true' },
  github: { event: { action: 'opened', issue: { user: { type: 'User' } } } },
};

describe('evaluateGitHubActionsExpression logical not', () => {
  it.each([
    ["!(vars.FLAG == 'true')", false],
    ["!(vars.FLAG == 'false')", true],
    ['!vars.FLAG', false],
    ['!vars.MISSING', true],
    ['!!vars.FLAG', true],
    ["!(vars.FLAG == 'true' && github.event.action == 'opened')", false],
    [
      "!(vars.FLAG == 'true' && github.event.action == 'opened' && github.event.issue.user.type != 'Bot')",
      false,
    ],
    [
      "!(vars.FLAG == 'true' && github.event.action == 'closed' && github.event.issue.user.type != 'Bot')",
      true,
    ],
    ["!vars.MISSING && github.event.action == 'opened'", true],
    ["!vars.FLAG || github.event.action == 'opened'", true],
    ["github.event.action != 'opened'", false],
  ])('evaluates %s as %s', (expression, expected) => {
    expect(evaluateGitHubActionsExpression(expression, context)).toBe(expected);
  });

  it.each(['!', '!(', "!(vars.FLAG == 'true'"])(
    'throws on the malformed expression %s',
    (expression) => {
      expect(() =>
        evaluateGitHubActionsExpression(expression, context),
      ).toThrow(/GitHub Actions expression/);
    },
  );
});
