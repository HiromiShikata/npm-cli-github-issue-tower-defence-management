import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  consoleOperationKindParse,
  consoleOperationKinds,
  consoleOperationValueFieldNames,
} from './consoleOperation';
import type {
  ConsoleOperationKind,
  ConsoleOperationKindParseResult,
} from './consoleOperation';

type ExpectedOperationKindParseResult =
  | ConsoleOperationKindParseResult
  | { kind: 'ambiguousOperationKind'; candidates: ConsoleOperationKind[] };

type OperationContract = {
  kinds: Array<{
    kind: ConsoleOperationKind;
    valueFields: string[];
  }>;
  aliases: Array<
    | { alias: string; kind: ConsoleOperationKind }
    | { alias: string; kinds: ConsoleOperationKind[] }
  >;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isConsoleOperationKind = (
  value: unknown,
): value is ConsoleOperationKind =>
  typeof value === 'string' &&
  consoleOperationKinds.some((operationKind) => operationKind === value);

const isOperationContract = (value: unknown): value is OperationContract =>
  isRecord(value) &&
  Array.isArray(value.kinds) &&
  value.kinds.every(
    (kind): kind is Record<string, unknown> =>
      isRecord(kind) &&
      isConsoleOperationKind(kind.kind) &&
      Array.isArray(kind.valueFields) &&
      kind.valueFields.every((field) => typeof field === 'string'),
  ) &&
  Array.isArray(value.aliases) &&
  value.aliases.every(
    (alias): alias is Record<string, unknown> =>
      isRecord(alias) &&
      typeof alias.alias === 'string' &&
      (isConsoleOperationKind(alias.kind) ||
        (Array.isArray(alias.kinds) &&
          alias.kinds.every(isConsoleOperationKind))),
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

describe('consoleOperation shared contract', () => {
  it('exports the contract kinds in the canonical order', () => {
    expect(consoleOperationKinds).toEqual(contractKinds);
  });

  it('exports the contract field names for every canonical kind', () => {
    for (const { kind, valueFields } of contract.kinds) {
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
      ]),
    );
  });

  it('exports exactly the canonical kinds as field-name record keys', () => {
    expect(Object.keys(consoleOperationValueFieldNames)).toEqual(contractKinds);
  });

  it('parses every client pending operation kind as a canonical kind', () => {
    const clientSource = readFileSync(
      resolve(__dirname, '../../ui/src/domain/PendingOperation.ts'),
      'utf8',
    );
    const pendingOperationKindsMatch = clientSource.match(
      /PENDING_OPERATION_KINDS\s*=\s*\[([\s\S]*?)\]/,
    );
    const pendingOperationKindsLiteral = pendingOperationKindsMatch?.[1];
    if (pendingOperationKindsLiteral === undefined) {
      throw new Error('PENDING_OPERATION_KINDS array not found');
    }
    const pendingOperationKinds = [
      ...pendingOperationKindsLiteral.matchAll(/'([^']+)'/g),
    ].map(([, operationKind]) => operationKind);

    expect(pendingOperationKinds).not.toHaveLength(0);
    for (const operationKind of pendingOperationKinds) {
      expect(consoleOperationKindParse(operationKind).kind).not.toBe(
        'unknownOperationKind',
      );
    }
  });

  it('defines aliases only for canonical kinds and parses each alias as contracted', () => {
    const canonicalKindSet = new Set(contractKinds);

    for (const alias of contract.aliases) {
      expect(contractKinds).not.toContain(alias.alias);
      const operationKinds = 'kind' in alias ? [alias.kind] : alias.kinds;
      for (const operationKind of operationKinds) {
        expect(canonicalKindSet.has(operationKind)).toBe(true);
      }

      const expected: ExpectedOperationKindParseResult =
        'kind' in alias
          ? { kind: 'parsed', operationKind: alias.kind }
          : { kind: 'ambiguousOperationKind', candidates: alias.kinds };
      expect(consoleOperationKindParse(alias.alias)).toEqual(expected);
    }
  });
});
