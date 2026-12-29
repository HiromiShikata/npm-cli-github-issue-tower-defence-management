import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'jest-mock-extended';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import { createConsoleListsSyncWriter } from './consoleListsSyncWriter';

const project = mock<Project>({
  status: { name: 'Status', fieldId: 'status', statuses: [] },
  story: null,
});
const issue = mock<Issue>({ itemId: 'item-1', status: 'Awaiting Workspace' });

describe('createConsoleListsSyncWriter', () => {
  let outputDirectory: string;
  let configurationDirectory: string;

  beforeEach(() => {
    outputDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-sync-output-'),
    );
    configurationDirectory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'console-sync-config-'),
    );
    fs.writeFileSync(
      path.join(configurationDirectory, 'example.config.yaml'),
      'manager: owner\n',
    );
  });

  afterEach(() => {
    fs.rmSync(outputDirectory, { recursive: true, force: true });
    fs.rmSync(configurationDirectory, { recursive: true, force: true });
  });

  it('loads project settings and writes the supplied read without GitHub access', () => {
    const writer = createConsoleListsSyncWriter({
      consoleDataOutputDir: outputDirectory,
      projectConfigDirectory: configurationDirectory,
    });

    expect(
      writer({
        pjcode: 'example',
        project,
        issues: [issue],
        generatedAt: '2026-01-02T03:04:05Z',
      }),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(outputDirectory, 'example', 'queued', 'list.json'),
      ),
    ).toBe(true);
  });

  it('returns false when project settings are missing', () => {
    const writer = createConsoleListsSyncWriter({
      consoleDataOutputDir: outputDirectory,
      projectConfigDirectory: null,
    });

    expect(
      writer({
        pjcode: 'example',
        project,
        issues: [],
        generatedAt: '2026-01-02T03:04:05Z',
      }),
    ).toBe(false);
    expect(fs.existsSync(path.join(outputDirectory, 'example'))).toBe(false);
  });
});
