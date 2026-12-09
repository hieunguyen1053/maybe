import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => ({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.jsonc' },
    miniflare: { bindings: {
      TEST_MIGRATIONS: await readD1Migrations('db/d1'),
      API_KEY_ENCRYPTION_KEY: 'test-only-api-key-encryption-secret-32-bytes',
    } },
  })],
  test: { include: ['test/workers/**/*.test.ts'] },
}))
