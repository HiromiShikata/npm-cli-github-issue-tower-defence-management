import fs from 'fs';
import os from 'os';
import path from 'path';
import { NodeFileInboundOpusCheckStateRepository } from './NodeFileInboundOpusCheckStateRepository';
describe('NodeFileInboundOpusCheckStateRepository', () => {
  it('reads missing as null and persists state', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-'));
    try {
      const r = new NodeFileInboundOpusCheckStateRepository(
        path.join(d, 'state.json'),
      );
      expect(await r.read()).toBeNull();
      const state = {
        startedAtIso: '2026-12-13T00:00:00.000Z',
        checksCompleted: 0,
        lastCheckedAtIso: null,
        nextDueAtIso: '2026-12-13T01:00:00.000Z',
        stable: false,
        lastFailureAtIso: null,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        consumedRecordCount: 0,
        pendingFollowUps: [],
        pendingRuleFixTask: null,
      };
      await r.write(state);
      expect(await r.read()).toEqual(state);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('rejects a stored state without consumedRecordCount', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-'));
    try {
      const filePath = path.join(d, 'state.json');
      await fs.promises.writeFile(
        filePath,
        JSON.stringify({
          startedAtIso: '2026-12-13T00:00:00.000Z',
          checksCompleted: 0,
          lastCheckedAtIso: null,
          nextDueAtIso: '2026-12-13T01:00:00.000Z',
          stable: false,
          lastFailureAtIso: null,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          pendingFollowUps: [],
          pendingRuleFixTask: null,
        }),
      );
      await expect(
        new NodeFileInboundOpusCheckStateRepository(filePath).read(),
      ).rejects.toThrow(Error);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: 'with a fingerprint',
      checkFingerprint: 'fictional-fingerprint',
    },
    {
      name: 'without a fingerprint',
      checkFingerprint: undefined,
    },
  ])('accepts a state $name', async ({ checkFingerprint }) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-'));
    try {
      const state = {
        startedAtIso: '2026-12-13T00:00:00.000Z',
        checksCompleted: 0,
        lastCheckedAtIso: null,
        nextDueAtIso: '2026-12-13T01:00:00.000Z',
        stable: false,
        lastFailureAtIso: null,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        consumedRecordCount: 0,
        consecutiveFailedChecks: 0,
        pendingFollowUps: [],
        pendingRuleFixTask: null,
        ...(checkFingerprint === undefined ? {} : { checkFingerprint }),
      };
      const repository = new NodeFileInboundOpusCheckStateRepository(
        path.join(d, 'state.json'),
      );
      await repository.write(state);
      expect(await repository.read()).toEqual(state);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('rejects a numeric fingerprint', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'opus-'));
    try {
      const filePath = path.join(d, 'state.json');
      await fs.promises.writeFile(
        filePath,
        JSON.stringify({
          startedAtIso: '2026-12-13T00:00:00.000Z',
          checksCompleted: 0,
          lastCheckedAtIso: null,
          nextDueAtIso: '2026-12-13T01:00:00.000Z',
          stable: false,
          lastFailureAtIso: null,
          totalInputTokens: 0,
          totalOutputTokens: 0,
          consumedRecordCount: 0,
          pendingFollowUps: [],
          pendingRuleFixTask: null,
          checkFingerprint: 42,
        }),
      );
      await expect(
        new NodeFileInboundOpusCheckStateRepository(filePath).read(),
      ).rejects.toThrow(Error);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
