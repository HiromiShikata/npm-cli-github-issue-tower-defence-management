import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { LocalStorageRepository } from './LocalStorageRepository';
import { GoogleSpreadsheetRepository } from './GoogleSpreadsheetRepository';

const mockGoogleAuth = jest.fn();
const mockGoogleSheets = jest.fn();

type SpreadsheetGetResponse = {
  status: number;
  data: {
    sheets?: Array<{ properties?: { title?: string | null } | null }> | null;
  };
};

type ValuesGetResponse = {
  status: number;
  data: { values?: unknown[][] | null };
};

type SimpleResponse = { status: number; data: unknown };

const mockSpreadsheetsGet =
  jest.fn<
    (params: { spreadsheetId: string }) => Promise<SpreadsheetGetResponse>
  >();
const mockSpreadsheetsValuesGet =
  jest.fn<
    (params: {
      spreadsheetId: string;
      range: string;
    }) => Promise<ValuesGetResponse>
  >();
const mockSpreadsheetsValuesUpdate =
  jest.fn<
    (params: {
      spreadsheetId: string;
      range: string;
      valueInputOption: string;
      requestBody: { values: string[][] };
    }) => Promise<SimpleResponse>
  >();
const mockSpreadsheetsValuesAppend =
  jest.fn<
    (params: {
      spreadsheetId: string;
      range: string;
      valueInputOption: string;
      requestBody: { values: string[][] };
    }) => Promise<SimpleResponse>
  >();
const mockSpreadsheetsBatchUpdate = jest.fn<
  (params: {
    spreadsheetId: string;
    requestBody: {
      requests: Array<{ addSheet?: { properties?: { title?: string } } }>;
    };
  }) => Promise<SimpleResponse>
>();

const mockSheetsClient = {
  spreadsheets: {
    get: mockSpreadsheetsGet,
    values: {
      get: mockSpreadsheetsValuesGet,
      update: mockSpreadsheetsValuesUpdate,
      append: mockSpreadsheetsValuesAppend,
    },
    batchUpdate: mockSpreadsheetsBatchUpdate,
  },
};

jest.mock('googleapis', () => ({
  google: {
    auth: { GoogleAuth: mockGoogleAuth },
    sheets: mockGoogleSheets,
  },
}));

describe('GoogleSpreadsheetRepository default Sheets client', () => {
  const spreadsheetUrl =
    'https://docs.google.com/spreadsheets/d/spreadsheet-id/edit';
  const localStorageRepository = new LocalStorageRepository();

  beforeEach(() => {
    jest.clearAllMocks();
    mockGoogleSheets.mockReturnValue(mockSheetsClient);
    mockSpreadsheetsGet.mockResolvedValue({
      status: 200,
      data: { sheets: [{ properties: { title: 'Sheet1' } }] },
    });
    mockSpreadsheetsValuesGet.mockResolvedValue({
      status: 200,
      data: { values: [['existing']] },
    });
    mockSpreadsheetsValuesUpdate.mockResolvedValue({ status: 200, data: {} });
    mockSpreadsheetsValuesAppend.mockResolvedValue({ status: 200, data: {} });
    mockSpreadsheetsBatchUpdate.mockResolvedValue({ status: 200, data: {} });
  });

  test('forwards getSheet calls through the lazily loaded client', async () => {
    const repository = new GoogleSpreadsheetRepository(
      localStorageRepository,
      'dummy-service-account-key',
    );

    await expect(
      repository.getSheet(spreadsheetUrl, 'Sheet1'),
    ).resolves.toEqual([['existing']]);

    expect(mockGoogleAuth).toHaveBeenCalledWith({
      keyFile: './tmp/service-account-key.json',
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });
    expect(mockGoogleSheets).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsGet).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsGet).toHaveBeenCalledWith({
      spreadsheetId: 'spreadsheet-id',
    });
    expect(mockSpreadsheetsValuesGet).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsValuesGet).toHaveBeenCalledWith({
      spreadsheetId: 'spreadsheet-id',
      range: 'Sheet1',
    });
  });

  test('forwards updateCell calls through the lazily loaded client', async () => {
    const repository = new GoogleSpreadsheetRepository(
      localStorageRepository,
      'dummy-service-account-key',
    );

    await repository.updateCell(spreadsheetUrl, 'Sheet1', 1, 2, 'updated');

    expect(mockGoogleSheets).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsValuesUpdate).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsValuesUpdate).toHaveBeenCalledWith({
      spreadsheetId: 'spreadsheet-id',
      range: 'Sheet1!C2',
      valueInputOption: 'RAW',
      requestBody: { values: [['updated']] },
    });
  });

  test('forwards appendSheetValues calls through the lazily loaded client', async () => {
    const repository = new GoogleSpreadsheetRepository(
      localStorageRepository,
      'dummy-service-account-key',
    );

    await repository.appendSheetValues(spreadsheetUrl, 'Sheet1', [
      ['appended'],
    ]);

    expect(mockGoogleSheets).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsValuesAppend).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsValuesAppend).toHaveBeenCalledWith({
      spreadsheetId: 'spreadsheet-id',
      range: 'Sheet1!A2:A',
      valueInputOption: 'RAW',
      requestBody: { values: [['appended']] },
    });
  });

  test('forwards createNewSheetIfNotExists calls through the lazily loaded client', async () => {
    mockSpreadsheetsGet.mockResolvedValue({
      status: 200,
      data: { sheets: [] },
    });
    const repository = new GoogleSpreadsheetRepository(
      localStorageRepository,
      'dummy-service-account-key',
    );

    await repository.createNewSheetIfNotExists(spreadsheetUrl, 'NewSheet');

    expect(mockGoogleSheets).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsBatchUpdate).toHaveBeenCalledTimes(1);
    expect(mockSpreadsheetsBatchUpdate).toHaveBeenCalledWith({
      spreadsheetId: 'spreadsheet-id',
      requestBody: {
        requests: [{ addSheet: { properties: { title: 'NewSheet' } } }],
      },
    });
  });
});
