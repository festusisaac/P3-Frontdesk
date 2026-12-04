import type { NextConfig } from 'next';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Local dev: read NEXT_PUBLIC_* from the monorepo-root .env. In Docker they are build args.
const rootEnv = resolve(__dirname, '../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  // Standalone output for the Docker image (§14). Off by default because on Windows it
  // needs symlink rights; apps/web/Dockerfile sets NEXT_OUTPUT=standalone.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  outputFileTracingRoot: resolve(__dirname, '../..'),
  transpilePackages: ['@p3/shared'],
  poweredByHeader: false,
  images: { remotePatterns: [{ protocol: 'https', hostname: '**' }] },
};

export default nextConfig;
