import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendConsoleOwnerMove,
  listConsoleOwnerMoves,
} from './consoleOwnerMoveStore';

describe('console owner move records used by console operations', () => {
  let outputDirectory: string;

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'console-owner-moves-'));
  });

  afterEach(() => {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  });

  it('records the tabs covered by a status, story, or all-tab operation', () => {
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'status-item',
      tabs: ['prs', 'failed-preparation', 'todo-by-human', 'in-tmux-by-human'],
      movedAtMs: Date.parse('2026-01-02T03:04:05Z'),
    });
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'story-item',
      tabs: ['workflow-blocker'],
      movedAtMs: Date.parse('2026-01-02T03:04:06Z'),
    });
    appendConsoleOwnerMove(outputDirectory, 'example', {
      projectItemId: 'deleted-item',
      tabs: [
        'workflow-blocker',
        'prs',
        'failed-preparation',
        'todo-by-human',
        'queued',
        'stories',
      ],
      movedAtMs: Date.parse('2026-01-02T03:04:07Z'),
    });

    expect(listConsoleOwnerMoves(outputDirectory, 'example')).toEqual([
      {
        projectItemId: 'status-item',
        tabs: ['prs', 'failed-preparation', 'todo-by-human', 'in-tmux-by-human'],
        movedAtMs: Date.parse('2026-01-02T03:04:05Z'),
      },
      {
        projectItemId: 'story-item',
        tabs: ['workflow-blocker'],
        movedAtMs: Date.parse('2026-01-02T03:04:06Z'),
      },
      {
        projectItemId: 'deleted-item',
        tabs: [
          'workflow-blocker',
          'prs',
          'failed-preparation',
          'todo-by-human',
          'queued',
          'stories',
        ],
        movedAtMs: Date.parse('2026-01-02T03:04:07Z'),
      },
    ]);
  });

  it('prunes records older than 24 hours and tolerates unreadable lines', () => {
    const recordPath = path.join(outputDirectory, 'example', '.owner-moves.jsonl');
    fs.mkdirSync(path.dirname(recordPath), { recursive: true });
    fs.writeFileSync(
      recordPath,
      [
        '{not-json}',
        JSON.stringify({
          projectItemId: 'old-item',
          tabs: ['prs'],
          movedAtMs: Date.parse('2026-01-01T00:00:00Z'),
        }),
        JSON.stringify({
          projectItemId: 'current-item',
          tabs: ['queued'],
          movedAtMs: Date.parse('2026-01-02T00:00:00Z'),
        }),
      ].join('\n'),
    );
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      expect(listConsoleOwnerMoves(outputDirectory, 'example')).toEqual([
        {
          projectItemId: 'current-item',
          tabs: ['queued'],
          movedAtMs: Date.parse('2026-01-02T00:00:00Z'),
        },
      ]);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
