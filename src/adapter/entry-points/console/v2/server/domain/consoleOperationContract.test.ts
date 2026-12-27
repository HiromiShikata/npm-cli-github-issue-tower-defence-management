import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  consoleOperationKinds,
  consoleOperationValueFieldNames,
} from './consoleOperation';
import type { ConsoleOperationKindName } from './consoleOperation';

type OperationContract = {
  kinds: Array<{
    kind: string;
    valueFields: string[];
  }>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isOperationContract = (value: unknown): value is OperationContract =>
  isRecord(value) &&
  Array.isArray(value.kinds) &&
  value.kinds.every(
    (kind): kind is Record<string, unknown> =>
      isRecord(kind) &&
      typeof kind.kind === 'string' &&
      Array.isArray(kind.valueFields) &&
      kind.valueFields.every((field) => typeof field === 'string'),
  );

const contractJson: unknown = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../contract/consoleOperationContract.json'),
    'utf8',
  ),
);
if (!isOperationContract(contractJson)) {
  throw new Error('Invalid console operation contract');
}
const contract = contractJson;
const contractKinds = contract.kinds.map(({ kind }) => kind);
const isCanonicalKindName = (
  value: string,
): value is ConsoleOperationKindName =>
  consoleOperationKinds.some((operationKind) => operationKind === value);

describe('consoleOperation shared contract', () => {
  it('exports the contract kinds in the canonical order', () => {
    expect(consoleOperationKinds).toEqual(contractKinds);
  });

  it('exports the contract field names for every canonical kind', () => {
    for (const { kind, valueFields } of contract.kinds) {
      if (!isCanonicalKindName(kind)) throw new Error('unknown canonical kind');
      expect(consoleOperationValueFieldNames[kind]).toEqual(valueFields);
    }
  });

  it('declares the client-compatible value fields for changed operation shapes', () => {
    expect(contract.kinds).toEqual(
      expect.arrayContaining([
        { kind: 'Story', valueFields: ['storyOptionId'] },
        {
          kind: 'DeleteStory',
          valueFields: ['storyOptionId'],
        },
        {
          kind: 'DependedIssue',
          valueFields: ['dependedIssueUrls', 'replaceExisting'],
        },
        { kind: 'Close', valueFields: ['isClosed', 'closeReason'] },
        {
          kind: 'Review',
          valueFields: ['reviewAction', 'commentBody', 'displayedHeadSha'],
        },
        {
          kind: 'Triage',
          valueFields: ['triageAction', 'commentBody', 'issueCommentBody'],
        },
        { kind: 'ClientDiagnosticsBatch', valueFields: ['events'] },
      ]),
    );
  });

  it('keeps the changed kinds exactly aligned with their canonical field names', () => {
    const changedKinds: Array<[ConsoleOperationKindName, readonly string[]]> = [
      ['Review', ['reviewAction', 'commentBody', 'displayedHeadSha']],
      ['Triage', ['triageAction', 'commentBody', 'issueCommentBody']],
      ['ClientDiagnosticsBatch', ['events']],
    ];
    for (const [kind, valueFields] of changedKinds) {
      expect(
        contract.kinds.find((contractKind) => contractKind.kind === kind),
      ).toEqual({ kind, valueFields });
      expect(consoleOperationValueFieldNames[kind]).toEqual(valueFields);
    }
  });

  it('exports exactly the canonical kinds as field-name record keys', () => {
    expect(Object.keys(consoleOperationValueFieldNames)).toEqual(contractKinds);
  });

  it('declares no operation aliases', () => {
    expect('aliases' in contract).toBe(false);
  });
});
