import { render, screen } from '@testing-library/react';
import { ConsoleUnwrittenOperationsBar } from './ConsoleUnwrittenOperationsBar';

describe('ConsoleUnwrittenOperationsBar', () => {
  it('renders nothing when all accepted operations are written', () => {
    const { container } = render(
      <ConsoleUnwrittenOperationsBar operations={[]} />,
    );

    expect(container.innerHTML).toBe('');
  });

  it('shows the unsent label, count, repository and issue number', () => {
    const operations = [
      {
        id: 'operation-1',
        issueUrl: 'https://github.com/example/repository/issues/42',
        acceptedAt: '2026-12-29T00:00:00.000Z',
        failed: false,
      },
      {
        id: 'operation-2',
        issueUrl: null,
        acceptedAt: '2026-12-29T00:01:00.000Z',
        failed: false,
      },
    ];
    render(<ConsoleUnwrittenOperationsBar operations={operations} />);

    expect(screen.getByText('未送信')).toBeVisible();
    expect(screen.getByText('2')).toBeVisible();
    expect(screen.queryByText(/送信失敗/)).not.toBeInTheDocument();
    expect(screen.getByText('example/repository #42')).toBeVisible();
    expect(screen.getByText('operation-2')).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'example/repository #42' }),
    ).toHaveAttribute(
      'href',
      'https://github.com/example/repository/issues/42',
    );
  });
  it('shows the failed count alongside the total unsent count', () => {
    const operations = [true, false, true].map((failed, index) => ({
      id: `operation-${index}`,
      issueUrl: null,
      acceptedAt: '2026-12-29T00:00:00.000Z',
      failed,
    }));
    render(<ConsoleUnwrittenOperationsBar operations={operations} />);

    expect(screen.getByText('未送信')).toBeVisible();
    expect(screen.getByText('3')).toBeVisible();
    expect(screen.getByText('送信失敗 2件')).toBeVisible();
  });
});
