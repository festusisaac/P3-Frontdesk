#!/usr/bin/env node
// Local testing only: expose the API to Meta through a free Cloudflare quick tunnel, point the Meta app's
// WhatsApp webhook at it, and keep it that way. Quick tunnels can be dropped by Cloudflare at any time
// (e.g. "Tunnel not found" after a network blip); when that happens this starts a new one and
// re-registers the new URL with Meta automatically.
//
//   node infra/scripts/dev-tunnel.mjs            (reads META_APP_ID, META_APP_SECRET, META_VERIFY_TOKEN, API_PORT from .env)
//
// Needs cloudflared (winget install Cloudflare.cloudflared / brew install cloudflared).
// Production does not use this: Meta calls https://API_DOMAIN/webhooks/whatsapp directly.
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(root, '.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const { META_APP_ID: appId, META_APP_SECRET: secret, META_VERIFY_TOKEN: verifyToken } = env;
const port = env.API_PORT || '3001';
const graph = `https://graph.facebook.com/${env.META_GRAPH_VERSION || 'v27.0'}`;
const FIELDS = 'messages,message_template_status_update,template_category_update,account_update';
if (!appId || !secret || !verifyToken) {
  console.error('Set META_APP_ID, META_APP_SECRET and META_VERIFY_TOKEN in .env first.');
  process.exit(1);
}

function findCloudflared() {
  for (const p of ['C:/Program Files (x86)/cloudflared/cloudflared.exe', 'C:/Program Files/cloudflared/cloudflared.exe']) if (fs.existsSync(p)) return p;
  try {
    execSync('cloudflared --version', { stdio: 'ignore' });
    return 'cloudflared';
  } catch {
    console.error('cloudflared not found. Install it: winget install Cloudflare.cloudflared');
    process.exit(1);
  }
}
const bin = findCloudflared();
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function healthy(url) {
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(10_000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function registerWithMeta(url) {
  const body = new URLSearchParams({ object: 'whatsapp_business_account', callback_url: `${url}/webhooks/whatsapp`, verify_token: verifyToken, fields: FIELDS, access_token: `${appId}|${secret}` });
  const r = await fetch(`${graph}/${appId}/subscriptions`, { method: 'POST', body });
  const j = await r.json();
  if (!r.ok || !j.success) throw new Error(JSON.stringify(j).slice(0, 300));
}

let child = null;
async function startTunnel() {
  if (child) child.kill();
  child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no tunnel URL after 60 s')), 60_000);
    const onData = (d) => {
      const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m) {
        clearTimeout(timer);
        resolve(m[0]);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', () => reject(new Error('cloudflared exited')));
  });
  // DNS for a new quick tunnel takes a few seconds to appear
  for (let i = 0; i < 30 && !(await healthy(url)); i++) await sleep(3000);
  if (!(await healthy(url))) throw new Error(`${url} not reachable (is the API running on port ${port}?)`);
  await registerWithMeta(url);
  log(`Tunnel up and Meta webhook set to ${url}/webhooks/whatsapp`);
  return url;
}

let current = null;
let failures = 0;
for (;;) {
  try {
    if (!current) current = await startTunnel();
    await sleep(30_000);
    if (await healthy(current)) {
      failures = 0;
      continue;
    }
    // Is it the API or the tunnel? Only replace the tunnel when the API itself is fine.
    if (!(await healthy(`http://localhost:${port}`))) {
      log(`API on port ${port} is not responding; waiting for it…`);
      continue;
    }
    if (++failures >= 2) {
      log('Tunnel stopped responding; starting a new one…');
      current = null;
    }
  } catch (err) {
    log(`Problem: ${err.message}. Retrying in 15 s…`);
    current = null;
    await sleep(15_000);
  }
}
