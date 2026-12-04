import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Loads the monorepo-root .env into process.env for local dev, before any module is
 * imported (some modules read env at import time). In Docker the variables come from
 * env_file and no .env exists inside the image, so this is a no-op there.
 * Existing environment variables are never overwritten.
 */
for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
  if (existsSync(candidate)) {
    process.loadEnvFile(candidate);
    break;
  }
}
