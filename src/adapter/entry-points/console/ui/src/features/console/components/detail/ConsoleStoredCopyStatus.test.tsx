import { render, screen } from '@testing-library/react';
import { ConsoleStoredCopyStatus } from './ConsoleStoredCopyStatus';

describe('ConsoleStoredCopyStatus', () => {
  it('renders exactly one sync-time line for a stored copy', () => {
    render(
      <ConsoleStoredCopyStatus
        syncedAt="2026-12-19T00:00:00.000Z"
        nowIso="2026-12-19T01:00:00.000Z"
      />,
    );
    expect(screen.getByText(/Stored copy · synced/)).toBeInTheDocument();
    expect(screen.queryByText(/Copy from/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/synced/)).toHaveLength(1);
    expect(screen.queryByText('Not loaded.')).not.toBeInTheDocument();
  });

  it('renders the empty-copy message when there is no sync timestamp', () => {
    render(
      <ConsoleStoredCopyStatus
        syncedAt={null}
        nowIso="2026-12-19T01:00:00.000Z"
      />,
    );
    expect(screen.getByText('No copy on this device yet')).toBeInTheDocument();
    expect(screen.queryByText('Not loaded.')).not.toBeInTheDocument();
  });
});

describe('ConsoleStoredCopyStatus sync-time line', () => {
  it('renders exactly one sync-time line for a synced copy', () => {
    render(
      <ConsoleStoredCopyStatus
        syncedAt="2026-12-19T00:00:00.000Z"
        nowIso="2026-12-19T01:00:00.000Z"
      />,
    );
    expect(screen.getAllByText(/Copy from/)).toHaveLength(1);
    expect(screen.getByText(/^Copy from/).textContent).toMatch(/^Copy from/);
    expect(screen.queryByText(/Stored copy/)).not.toBeInTheDocument();
  });
});
