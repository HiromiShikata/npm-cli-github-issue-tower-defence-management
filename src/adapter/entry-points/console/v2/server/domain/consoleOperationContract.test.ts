import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  consoleOperationKinds,
  consoleOperationValueFieldNames,
} from './consoleOperation';
import type { ConsoleOperationKind } from './consoleOperation';

type OperationContract = {
  kinds: Array<{
    kind: ConsoleOperationKind;
    valueFields: string[];
  }>;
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

  it('exports exactly the canonical kinds as field-name record keys', () => {
    expect(Object.keys(consoleOperationValueFieldNames)).toEqual(contractKinds);
  });
});
