import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  consoleOperationKinds,
  consoleOperationKindTargetsProject,
  consoleOperationValueFieldNames,
} from '../../../server/domain/consoleOperation';
import * as pendingOperationModule from './PendingOperation';
import {
  PENDING_OPERATION_VALUE_FIELD_NAMES,
  PENDING_OPERATION_VALUE_KINDS,
  PROJECT_TARGETED_PENDING_OPERATION_KINDS,
} from './PendingOperation';

type OperationContract = {
  kinds: Array<{
    kind: keyof typeof PENDING_OPERATION_VALUE_FIELD_NAMES;
    valueFields: string[];
  }>;
};

const contract = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../contract/consoleOperationContract.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as OperationContract;
const contractKinds = contract.kinds.map(({ kind }) => kind);

describe('PendingOperation shared contract', () => {
  it('matches the server project-targeted operation kinds', () => {
    const serverProjectTargetedKinds = consoleOperationKinds.filter((kind) =>
      consoleOperationKindTargetsProject(kind),
    );

    expect(PROJECT_TARGETED_PENDING_OPERATION_KINDS).toEqual(
      serverProjectTargetedKinds,
    );
  });

  it('exports the contract kinds in the canonical order', () => {
    expect(PENDING_OPERATION_VALUE_KINDS).toEqual(contractKinds);
    expect(PENDING_OPERATION_VALUE_KINDS).toEqual(consoleOperationKinds);
  });

  it('exports the contract field names for every canonical kind', () => {
    for (const { kind, valueFields } of contract.kinds) {
      expect(PENDING_OPERATION_VALUE_FIELD_NAMES[kind]).toEqual(valueFields);
      expect(consoleOperationValueFieldNames[kind]).toEqual(valueFields);
    }
  });

  it('exports only value-kind pending operations', () => {
    expect('PENDING_OPERATION_KINDS' in pendingOperationModule).toBe(false);
  });

  it('exports the depended issue and close fields from the shared contract', () => {
    expect(PENDING_OPERATION_VALUE_FIELD_NAMES.DependedIssue).toEqual([
      'dependedIssueUrls',
      'replaceExisting',
    ]);
    expect(PENDING_OPERATION_VALUE_FIELD_NAMES.Close).toEqual([
      'isClosed',
      'closeReason',
    ]);
  });

  it('exports exactly the canonical kinds as field-name record keys', () => {
    expect(Object.keys(PENDING_OPERATION_VALUE_FIELD_NAMES)).toEqual(
      contractKinds,
    );
  });

  it('requires previous values for issue content operations', () => {
    expect(PENDING_OPERATION_VALUE_FIELD_NAMES.IssueRename).toEqual([
      'newTitle',
      'previousTitle',
    ]);
    expect(PENDING_OPERATION_VALUE_FIELD_NAMES.IssueBodyUpdate).toEqual([
      'body',
      'previousBody',
    ]);
    expect(PENDING_OPERATION_VALUE_FIELD_NAMES.IssueCommentBodyUpdate).toEqual([
      'commentId',
      'body',
      'previousBody',
    ]);
  });
});
