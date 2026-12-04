#!/usr/bin/env node
// Creates .env from .env.example with freshly generated secrets.
// Usage: node infra/scripts/init-env.mjs [target=.env]   (refuses to overwrite an existing file)
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const target = process.argv[2] ?? '.env';
if (existsSync(target)) {
  console.error(`${target} already exists — not overwriting.`);
  process.exit(1);
}

const secrets = {
  JWT_SECRET: randomBytes(48).toString('base64url'),
  JWT_REFRESH_SECRET: randomBytes(48).toString('base64url'),
  ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  POSTGRES_PASSWORD: randomBytes(24).toString('base64url'),
  META_VERIFY_TOKEN: randomBytes(24).toString('base64url'),
  BULL_BOARD_PASSWORD: randomBytes(18).toString('base64url'),
};

let text = readFileSync('.env.example', 'utf8');
for (const [key, value] of Object.entries(secrets)) {
  text = text.replace(new RegExp(`^${key}=.*$`, 'm'), `${key}=${value}`);
}
// Keep DATABASE_URL in sync with the generated Postgres password
text = text.replace(/^(DATABASE_URL=postgresql:\/\/[^:]+:)[^@]+@/m, `$1${secrets.POSTGRES_PASSWORD}@`);

writeFileSync(target, text);
console.log(`Created ${target} with generated secrets.`);
