import {
  mintReadOnlyTokensFromKeyPaths,
  mintTokenFromKeyPath,
} from './githubAppTokenMinter';
import { generateKeyPairSync } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { inspect } from 'util';

const isTokenRequestBody = (
  value: unknown,
): value is { permissions?: Record<string, string> } => {
  if (typeof value !== 'object' || value === null) return false;
  if (!('permissions' in value)) return true;
  const { permissions } = value;
  return (
    typeof permissions === 'object' &&
    permissions !== null &&
    Object.values(permissions).every(
      (level: unknown) => typeof level === 'string',
    )
  );
};

describe('mintTokenFromKeyPath', () => {
  let errorSpy: jest.SpyInstance;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  it('returns null when key file does not exist', async () => {
    const result = await mintTokenFromKeyPath(
      '/nonexistent/path/missing-private-key.pem',
      'HiromiShikata',
    );
    expect(result).toBeNull();
  });

  it('logs an error when key file does not exist', async () => {
    await mintTokenFromKeyPath(
      '/nonexistent/path/missing-private-key.pem',
      'HiromiShikata',
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '[githubAppTokenMinter] failed to mint token from /nonexistent/path/missing-private-key.pem:',
      ),
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });
});

describe('mintReadOnlyTokensFromKeyPaths', () => {
  it('returns empty array when key file is missing', async () => {
    const result = await mintReadOnlyTokensFromKeyPaths([
      '/nonexistent/missing-private-key.pem',
    ]);
    expect(result).toEqual([]);
  });

  it('returns empty array for empty key paths', async () => {
    const result = await mintReadOnlyTokensFromKeyPaths([]);
    expect(result).toEqual([]);
  });

  it('skips first path returning null and returns token from second path', async () => {
    const mintFn = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce('minted-token-from-second-key');

    const result = await mintReadOnlyTokensFromKeyPaths(
      ['/path/key1-private-key.pem', '/path/key2-private-key.pem'],
      'HiromiShikata',
      mintFn,
    );

    expect(result).toEqual(['minted-token-from-second-key']);
    expect(mintFn).toHaveBeenCalledTimes(2);
    expect(mintFn).toHaveBeenNthCalledWith(
      1,
      '/path/key1-private-key.pem',
      'HiromiShikata',
    );
    expect(mintFn).toHaveBeenNthCalledWith(
      2,
      '/path/key2-private-key.pem',
      'HiromiShikata',
    );
  });

  it('returns empty array when all key paths yield null', async () => {
    const mintFn = jest.fn().mockResolvedValue(null);
    const result = await mintReadOnlyTokensFromKeyPaths(
      ['/path/key1-private-key.pem', '/path/key2-private-key.pem'],
      'HiromiShikata',
      mintFn,
    );
    expect(result).toEqual([]);
  });

  it('collects tokens from all key paths that succeed', async () => {
    const mintFn = jest
      .fn()
      .mockResolvedValueOnce('token-from-key1')
      .mockResolvedValueOnce('token-from-key2');

    const result = await mintReadOnlyTokensFromKeyPaths(
      ['/path/key1-private-key.pem', '/path/key2-private-key.pem'],
      'HiromiShikata',
      mintFn,
    );

    expect(result).toEqual(['token-from-key1', 'token-from-key2']);
  });
});

describe('mintTokenFromKeyPath GitHub error logging', () => {
  it('does not print the bearer JWT or authorization header when GitHub returns HTTP 401', async () => {
    const originalFetch = globalThis.fetch;
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const directory = mkdtempSync(join(tmpdir(), 'github-app-token-test-'));
    const keyPath = join(directory, 'app-private-key.pem');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(
      join(directory, 'app.json'),
      JSON.stringify({ client_id: 'client-id-for-test' }),
    );
    let authorizationHeader: string | null = null;
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const request = input instanceof Request ? input : new Request(input);
      authorizationHeader = request.headers.get('authorization');
      return new Response('Unauthorized', { status: 401 });
    });

    try {
      await mintTokenFromKeyPath(keyPath, 'test-account');
      const output = inspect(errorSpy.mock.calls, { depth: null });

      expect(authorizationHeader).toMatch(/^Bearer /);
      if (authorizationHeader === null) {
        throw new Error('Expected the mocked request to carry authorization');
      }
      expect(output).not.toContain(authorizationHeader);
      expect(output.toLowerCase()).not.toContain('authorization');
    } finally {
      globalThis.fetch = originalFetch;
      errorSpy.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('mintTokenFromKeyPath permissions request', () => {
  it('requests statuses and checks read permissions for the minted App token', async () => {
    const originalFetch = globalThis.fetch;
    const directory = mkdtempSync(
      join(tmpdir(), 'github-app-token-permissions-test-'),
    );
    const keyPath = join(directory, 'app-private-key.pem');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(
      join(directory, 'app.json'),
      JSON.stringify({ client_id: 'client-id-for-test' }),
    );
    let requestedBody: unknown = null;
    globalThis.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request =
          input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/app/installations')) {
          return new Response(
            JSON.stringify([{ id: 5, account: { login: 'HiromiShikata' } }]),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        if (request.url.endsWith('/app/installations/5/access_tokens')) {
          requestedBody = await request.json();
          return new Response(JSON.stringify({ token: 'minted-token' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    );

    try {
      const token = await mintTokenFromKeyPath(keyPath, 'HiromiShikata');

      expect(token).toBe('minted-token');
      expect(requestedBody).toMatchObject({
        permissions: { statuses: 'read', checks: 'read' },
      });
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('mintTokenFromKeyPath administration permission request', () => {
  it('requests the administration read permission alongside the other read permissions for the minted App token', async () => {
    const originalFetch = globalThis.fetch;
    const directory = mkdtempSync(
      join(tmpdir(), 'github-app-token-administration-test-'),
    );
    const keyPath = join(directory, 'app-private-key.pem');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
    writeFileSync(
      join(directory, 'app.json'),
      JSON.stringify({ client_id: 'client-id-for-test' }),
    );
    const captured: { body: { permissions?: Record<string, string> } | null } =
      { body: null };
    globalThis.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request =
          input instanceof Request ? input : new Request(input, init);
        if (request.url.endsWith('/app/installations')) {
          return new Response(
            JSON.stringify([{ id: 5, account: { login: 'HiromiShikata' } }]),
            {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }
        if (request.url.endsWith('/app/installations/5/access_tokens')) {
          const body: unknown = JSON.parse(await request.text());
          captured.body = isTokenRequestBody(body) ? body : null;
          return new Response(JSON.stringify({ token: 'minted-token' }), {
            status: 201,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    );

    try {
      const token = await mintTokenFromKeyPath(keyPath, 'HiromiShikata');

      expect(token).toBe('minted-token');
      expect(captured.body?.permissions).toEqual({
        administration: 'read',
        checks: 'read',
        contents: 'read',
        issues: 'read',
        metadata: 'read',
        pull_requests: 'read',
        statuses: 'read',
      });
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('mintReadOnlyTokensFromKeyPaths installation account', () => {
  it('passes HiromiShikata as the installation account when none is given', async () => {
    const mintFn = jest.fn().mockResolvedValue(null);

    await mintReadOnlyTokensFromKeyPaths(
      ['/path/key1-private-key.pem'],
      undefined,
      mintFn,
    );

    expect(mintFn).toHaveBeenCalledWith(
      '/path/key1-private-key.pem',
      'HiromiShikata',
    );
  });

  it('skips an App that has no installation for the account and mints from the App that does', async () => {
    const originalFetch = globalThis.fetch;
    const withoutInstallationDirectory = mkdtempSync(
      join(tmpdir(), 'github-app-token-no-installation-test-'),
    );
    const withInstallationDirectory = mkdtempSync(
      join(tmpdir(), 'github-app-token-with-installation-test-'),
    );
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    writeFileSync(
      join(withoutInstallationDirectory, 'app-private-key.pem'),
      privateKeyPem,
    );
    writeFileSync(
      join(withoutInstallationDirectory, 'app.json'),
      JSON.stringify({ client_id: 'client-id-without-installation' }),
    );
    writeFileSync(
      join(withInstallationDirectory, 'app-private-key.pem'),
      privateKeyPem,
    );
    writeFileSync(
      join(withInstallationDirectory, 'app.json'),
      JSON.stringify({ client_id: 'client-id-with-installation' }),
    );
    const clientIdOfRequest = (request: Request): string => {
      const bearer = request.headers.get('authorization') ?? '';
      const payload = bearer.replace('Bearer ', '').split('.')[1] ?? '';
      const claims: unknown = JSON.parse(
        Buffer.from(payload, 'base64url').toString('utf-8'),
      );
      return typeof claims === 'object' &&
        claims !== null &&
        'iss' in claims &&
        typeof claims.iss === 'string'
        ? claims.iss
        : '';
    };
    const requestedUrls: string[] = [];
    globalThis.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request =
          input instanceof Request ? input : new Request(input, init);
        requestedUrls.push(request.url);
        if (request.url.endsWith('/app/installations')) {
          const installations =
            clientIdOfRequest(request) === 'client-id-with-installation'
              ? [{ id: 5, account: { login: 'HiromiShikata' } }]
              : [{ id: 6, account: { login: 'another-account' } }];
          return new Response(JSON.stringify(installations), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (request.url.endsWith('/app/installations/5/access_tokens')) {
          return new Response(
            JSON.stringify({ token: 'token-from-installed-app' }),
            { status: 201, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('Not Found', { status: 404 });
      },
    );

    try {
      const tokens = await mintReadOnlyTokensFromKeyPaths([
        join(withoutInstallationDirectory, 'app-private-key.pem'),
        join(withInstallationDirectory, 'app-private-key.pem'),
      ]);

      expect(tokens).toEqual(['token-from-installed-app']);
      expect(
        requestedUrls.some((url) =>
          url.endsWith('/app/installations/6/access_tokens'),
        ),
      ).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(withoutInstallationDirectory, { recursive: true, force: true });
      rmSync(withInstallationDirectory, { recursive: true, force: true });
    }
  });
});
