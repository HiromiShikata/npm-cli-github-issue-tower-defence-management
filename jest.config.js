const path = require('node:path');

const consoleUiRoot = path.join(
  __dirname,
  'src',
  'adapter',
  'entry-points',
  'console',
  'ui',
);
const consolePackageVersion = require('./package.json').version;

module.exports = {
  maxWorkers: 2,
  forceExit: true,
  testTimeout: 60000,
  collectCoverage: true,
  coverageDirectory: 'reports/coverage',
  reporters: [
    'default',
    ['jest-junit', { outputDirectory: 'reports/jest-junit' }],
    [
      './node_modules/jest-html-reporter',
      { outputPath: 'reports/jest-html-reporter/index.html' },
    ],
  ],
  projects: [
    {
      displayName: 'backend',
      preset: 'ts-jest',
      testEnvironment: 'node',
      setupFiles: ['<rootDir>/jest.setup.js'],
      transform: {
        '^.+\\.ts?$': ['ts-jest', { tsconfig: 'tsconfig.jest.json' }],
        '^.+\\.js$': ['ts-jest', { tsconfig: 'tsconfig.jest.json' }],
      },
      transformIgnorePatterns: ['<rootDir>/node_modules/(?!(ky|commander)/)'],
      testPathIgnorePatterns: [
        '/node_modules/',
        '/bin/',
        '/dist/',
        '/src/adapter/entry-points/console/ui/',
        '/src/adapter/entry-points/console/v2/ui/',
        '/scripts/typescript/',
        '/src/adapter/repositories/issue/GraphqlProjectItemRepository.integration.test.ts',
      ],
    },
    {
      displayName: 'backend-live-integration',
      preset: 'ts-jest',
      testEnvironment: 'node',
      setupFiles: ['<rootDir>/jest.setup.js'],
      transform: {
        '^.+\\.ts?$': ['ts-jest', { tsconfig: 'tsconfig.jest.json' }],
        '^.+\\.js$': ['ts-jest', { tsconfig: 'tsconfig.jest.json' }],
      },
      transformIgnorePatterns: ['<rootDir>/node_modules/(?!(ky|commander)/)'],
      testMatch: [
        '<rootDir>/src/adapter/repositories/issue/GraphqlProjectItemRepository.integration.test.ts',
        '<rootDir>/src/adapter/entry-points/console/v2/server/adapter/repository/githubConsoleProjectFieldOperationApplier.integration.test.ts',
      ],
    },
    {
      displayName: 'console-ui',
      globals: { __CONSOLE_BUNDLE_VERSION__: consolePackageVersion },
      rootDir: consoleUiRoot,
      testEnvironment: 'jsdom',
      setupFiles: ['<rootDir>/jest-globals.cjs'],
      setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
      transform: {
        '^.+\\.(ts|tsx)$': [
          'ts-jest',
          {
            tsconfig: {
              jsx: 'react-jsx',
              esModuleInterop: true,
              module: 'CommonJS',
              moduleResolution: 'Node',
              verbatimModuleSyntax: false,
              types: ['jest', 'node', '@testing-library/jest-dom'],
            },
          },
        ],
        '^.+\\.js$': [
          'ts-jest',
          {
            tsconfig: {
              allowJs: true,
              esModuleInterop: true,
              module: 'CommonJS',
              moduleResolution: 'Node',
              verbatimModuleSyntax: false,
            },
          },
        ],
      },
      transformIgnorePatterns: [
        '/node_modules/(?!(marked|marked-emoji|gemoji)/)',
      ],
      moduleNameMapper: {
        '\\.(css|less|scss)$': '<rootDir>/jest.styleMock.js',
        '^@/(.*)$': '<rootDir>/src/$1',
      },
      testMatch: ['<rootDir>/src/**/*.test.{ts,tsx}'],
    },
  ],
};
