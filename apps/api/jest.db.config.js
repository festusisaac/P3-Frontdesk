/** Integration tests against the real dev Postgres: `pnpm --filter @p3/api test:db` (needs `pnpm infra:up`). */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'test',
  testRegex: '.*[.]db-spec[.]ts$',
  transform: { '^.+[.]ts$': 'ts-jest' },
  testEnvironment: 'node',
  testTimeout: 30000,
};
