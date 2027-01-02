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

// The only test that runs the real ffmpeg binary. It is excluded from the
// backend project and run by the backend-ffmpeg-integration project, so the
// shard jobs never install ffmpeg. Both projects read this one path.
const ffmpegIntegrationTestFile =
  'src/adapter/repositories/videoAttachmentSplitter.integration.test.ts';

const backendProjectSettings = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/jest.setup.js'],
  transform: {
    '^.+\\.ts?$': 'ts-jest',
    '^.+\\.js$': ['ts-jest', { tsconfig: { allowJs: true } }],
  },
  transformIgnorePatterns: ['<rootDir>/node_modules/(?!(ky|commander)/)'],
};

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
      ...backendProjectSettings,
      displayName: 'backend',
      testPathIgnorePatterns: [
        '/node_modules/',
        '/bin/',
        '/dist/',
        '/src/adapter/entry-points/console/ui/',
        '/src/adapter/entry-points/console/v2/ui/',
        '/scripts/typescript/',
        '/src/adapter/repositories/issue/GraphqlProjectItemRepository.integration.test.ts',
        `/${ffmpegIntegrationTestFile}`,
      ],
    },
    {
      ...backendProjectSettings,
      displayName: 'backend-ffmpeg-integration',
      testMatch: [`<rootDir>/${ffmpegIntegrationTestFile}`],
    },
    {
      displayName: 'backend-live-integration',
      preset: 'ts-jest',
      testEnvironment: 'node',
      setupFiles: ['<rootDir>/jest.setup.js'],
      transform: {
        '^.+\\.ts?$': 'ts-jest',
        '^.+\\.js$': ['ts-jest', { tsconfig: { allowJs: true } }],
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
