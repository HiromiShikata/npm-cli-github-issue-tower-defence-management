import { SpreadsheetRepository } from '../../domain/usecases/adapter-interfaces/SpreadsheetRepository';
import type { google as GoogleApis } from 'googleapis';
import { LocalStorageRepository } from './LocalStorageRepository';
import dotenv from 'dotenv';
dotenv.config();

interface SheetsApiClient {
  spreadsheets: {
    get(params: { spreadsheetId: string }): Promise<{
      status: number;
      data: {
        sheets?: Array<{
          properties?: { title?: string | null } | null;
        }> | null;
      };
    }>;
    values: {
      get(params: { spreadsheetId: string; range: string }): Promise<{
        status: number;
        data: { values?: unknown[][] | null };
      }>;
      update(params: {
        spreadsheetId: string;
        range: string;
        valueInputOption: string;
        requestBody: { values: string[][] };
      }): Promise<{ status: number; data: unknown }>;
      append(params: {
        spreadsheetId: string;
        range: string;
        valueInputOption: string;
        requestBody: { values: string[][] };
      }): Promise<{ status: number; data: unknown }>;
    };
    batchUpdate(params: {
      spreadsheetId: string;
      requestBody: {
        requests: Array<{ addSheet?: { properties?: { title?: string } } }>;
      };
    }): Promise<{ status: number; data: unknown }>;
  };
}

type GoogleSheetsApi = ReturnType<typeof GoogleApis.sheets>;

const lazyGoogleSheetsClient = (keyFile: string): SheetsApiClient => {
  let googleSheets: Promise<GoogleSheetsApi> | undefined;
  const loadGoogleSheets = (): Promise<GoogleSheetsApi> => {
    googleSheets ??= (async () => {
      const { google } = await import('googleapis');
      const auth = new google.auth.GoogleAuth({
        keyFile,
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
      });
      return google.sheets({ version: 'v4', auth });
    })();
    return googleSheets;
  };
  return {
    spreadsheets: {
      get: async (params: { spreadsheetId: string }) =>
        (await loadGoogleSheets()).spreadsheets.get(params),
      values: {
        get: async (params: { spreadsheetId: string; range: string }) =>
          (await loadGoogleSheets()).spreadsheets.values.get(params),
        update: async (params: {
          spreadsheetId: string;
          range: string;
          valueInputOption: string;
          requestBody: { values: string[][] };
        }) => (await loadGoogleSheets()).spreadsheets.values.update(params),
        append: async (params: {
          spreadsheetId: string;
          range: string;
          valueInputOption: string;
          requestBody: { values: string[][] };
        }) => (await loadGoogleSheets()).spreadsheets.values.append(params),
      },
      batchUpdate: async (params: {
        spreadsheetId: string;
        requestBody: {
          requests: Array<{
            addSheet?: { properties?: { title?: string } };
          }>;
        };
      }) => (await loadGoogleSheets()).spreadsheets.batchUpdate(params),
    },
  };
};

export class GoogleSpreadsheetRepository implements SpreadsheetRepository {
  keyFile = './tmp/service-account-key.json';
  private readonly sheetsClient: SheetsApiClient;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(
    readonly localStorageRepository: LocalStorageRepository,
    serviceAccountKey: string = process.env.GOOGLE_SERVICE_ACCOUNT_KEY ||
      'dummy',
    sheetsClientFactory?: () => SheetsApiClient,
    sleepFn: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.sleepFn = sleepFn;
    this.localStorageRepository.write(this.keyFile, serviceAccountKey);
    this.sheetsClient = sheetsClientFactory
      ? sheetsClientFactory()
      : lazyGoogleSheetsClient(this.keyFile);
  }

  private callWithRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
    const backoffMs = [1000, 2000, 4000];
    let lastError: unknown;
    for (let attempt = 0; attempt <= backoffMs.length; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        const isQuotaError = (() => {
          if (!(error instanceof Error)) return false;
          if (error.message.includes('Quota exceeded')) return true;
          if ('status' in error && error.status === 429) return true;
          if ('code' in error && error.code === 429) return true;
          return false;
        })();
        if (!isQuotaError || attempt === backoffMs.length) {
          throw error;
        }
        await this.sleepFn(backoffMs[attempt]);
      }
    }
    throw lastError;
  };

  getSpreadsheetId = (spreadsheetUrl: string): string => {
    const url = new URL(spreadsheetUrl);
    return url.pathname.split('/')[3];
  };
  getSheet = async (
    spreadsheetUrl: string,
    sheetName: string,
  ): Promise<string[][] | null> => {
    const sheets = this.sheetsClient;
    const spreadsheetId = this.getSpreadsheetId(spreadsheetUrl);
    const responseSheet = await this.callWithRetry(() =>
      sheets.spreadsheets.get({
        spreadsheetId,
      }),
    );
    if (responseSheet.status !== 200) {
      throw new Error(
        `Failed to get sheet: ${responseSheet.status}. ${JSON.stringify(responseSheet.data)}`,
      );
    }
    const sheet = responseSheet.data.sheets?.find(
      (s) => s.properties?.title === sheetName,
    );
    if (!sheet) {
      return null;
    }
    const response = await this.callWithRetry(() =>
      sheets.spreadsheets.values.get({
        spreadsheetId,
        range: sheetName,
      }),
    );
    if (response.status !== 200) {
      throw new Error(
        `Failed to get sheet: ${response.status}. ${JSON.stringify(response.data)}`,
      );
    }
    if (!response.data.values) {
      return null;
    }
    return response.data.values.map((row) => row.map((cell) => String(cell)));
  };
  updateCell = async (
    spreadsheetUrl: string,
    sheetName: string,
    row: number,
    column: number,
    value: string,
  ): Promise<void> => {
    const sheets = this.sheetsClient;
    const spreadsheetId = this.getSpreadsheetId(spreadsheetUrl);
    await this.createNewSheetIfNotExists(spreadsheetUrl, sheetName);
    const response = await this.callWithRetry(() =>
      sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${sheetName}!${String.fromCharCode(65 + column)}${row + 1}`,
        valueInputOption: 'RAW',
        requestBody: {
          values: [[value]],
        },
      }),
    );
    if (response.status !== 200) {
      throw new Error(
        `Failed to update cell: ${response.status}. ${JSON.stringify(response.data)}`,
      );
    }
  };
  private sheetExists = async (
    spreadsheetUrl: string,
    sheetName: string,
  ): Promise<boolean> => {
    const sheets = this.sheetsClient;
    const spreadsheetId = this.getSpreadsheetId(spreadsheetUrl);
    const response = await this.callWithRetry(() =>
      sheets.spreadsheets.get({ spreadsheetId }),
    );
    if (response.status !== 200) {
      throw new Error(
        `Failed to get sheet: ${response.status}. ${JSON.stringify(response.data)}`,
      );
    }
    return (response.data.sheets ?? []).some(
      (sheet) => sheet.properties?.title === sheetName,
    );
  };
  createNewSheetIfNotExists = async (
    spreadsheetUrl: string,
    sheetName: string,
  ): Promise<void> => {
    const sheets = this.sheetsClient;
    const spreadsheetId = this.getSpreadsheetId(spreadsheetUrl);
    if (await this.sheetExists(spreadsheetUrl, sheetName)) {
      return;
    }
    const response = await this.callWithRetry(() =>
      sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: [
            {
              addSheet: {
                properties: {
                  title: sheetName,
                },
              },
            },
          ],
        },
      }),
    );
    if (response.status !== 200) {
      throw new Error(
        `Failed to create sheet: ${response.status}. ${JSON.stringify(response.data)}`,
      );
    }
  };

  appendSheetValues = async (
    spreadsheetUrl: string,
    sheetName: string,
    values: string[][],
  ): Promise<void> => {
    const sheets = this.sheetsClient;
    const spreadsheetId = this.getSpreadsheetId(spreadsheetUrl);
    await this.createNewSheetIfNotExists(spreadsheetUrl, sheetName);
    const sheet = await this.getSheet(spreadsheetUrl, sheetName);
    const range = `${sheetName}!A${sheet ? sheet.length + 1 : 1}:A`;
    const response = await this.callWithRetry(() =>
      sheets.spreadsheets.values.append({
        spreadsheetId,
        range: range,
        valueInputOption: 'RAW',
        requestBody: {
          values,
        },
      }),
    );
    if (response.status !== 200) {
      throw new Error(
        `Failed to append values: ${response.status}. ${JSON.stringify(response.data)}`,
      );
    }
  };
}
