#!/usr/bin/env node
/**
 * Drive the real CommerceAgent web UI with Playwright (Chromium, headless).
 *
 *   node drive.mjs RUN_ID JOURNEY.mjs [--anonymous] [--headed]
 *
 * JOURNEY.mjs exports `default async function ({ page, run, step, snap, api, expect })`.
 *   step(label, fn)  runs one user action and records it in steps.log
 *   snap(name)       writes <name>.aria.txt (ARIA snapshot) and <name>.png
 *   api(method, path, body?)  authenticated JSON call as the seeded admin,
 *                    for read-only side-effect checks after a UI action
 * Unless --anonymous, the browser starts logged in as the seeded admin
 * (logged in through POST /api/auth/login, the same endpoint the login form uses).
 * Evidence goes to .verify-artifacts/RUN_ID/<journey-name>/. Exit 1 on failure,
 * after a failure.png/failure.aria.txt snapshot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../../..');
const requireFromWeb = createRequire(path.join(repoRoot, 'web/package.json'));
const playwright = requireFromWeb('@playwright/test');
const { chromium, expect } = playwright;

const [runId, journeyArg, ...flags] = process.argv.slice(2);
if (!runId || !journeyArg) {
  console.error('usage: drive.mjs RUN_ID JOURNEY.mjs [--anonymous] [--headed]');
  process.exit(2);
}
const runsRoot = path.join(
  process.env.TMPDIR || '/tmp',
  'commerceagent-verify',
);
const envFile = path.join(runsRoot, runId, 'run.env');
if (!fs.existsSync(envFile)) {
  console.error(`no such run: ${runId} (${envFile} missing)`);
  process.exit(2);
}
const run = Object.fromEntries(
  fs
    .readFileSync(envFile, 'utf8')
    .split('\n')
    .filter((line) => line.includes('='))
    .map((line) => [
      line.slice(0, line.indexOf('=')),
      line.slice(line.indexOf('=') + 1),
    ]),
);
const journeyPath = path.resolve(journeyArg);
const journeyName = path.basename(journeyPath).replace(/\.m?js$/, '');
const outDir = path.join(run.ARTIFACTS, journeyName);
fs.mkdirSync(outDir, { recursive: true });
const stepsLog = path.join(outDir, 'steps.log');
fs.writeFileSync(
  stepsLog,
  `run ${runId} journey ${journeyName} at ${new Date().toISOString()}\n`,
);
const log = (line) => {
  fs.appendFileSync(stepsLog, `${line}\n`);
  console.log(line);
};

async function adminCookie() {
  const res = await fetch(`${run.URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: run.ADMIN_USER,
      password: run.ADMIN_PASS,
    }),
  });
  if (!res.ok) throw new Error(`admin login failed: HTTP ${res.status}`);
  const raw = res.headers.get('set-cookie') || '';
  const match = /commerceagent_session=([^;]+)/.exec(raw);
  if (!match) throw new Error('admin login returned no session cookie');
  return match[1];
}

const anonymous = flags.includes('--anonymous');
const browser = await chromium.launch({
  headless: !flags.includes('--headed'),
});
const context = await browser.newContext({ baseURL: run.URL, locale: 'zh-CN' });
let sessionCookie = null;
if (!anonymous) {
  if (!run.ADMIN_USER)
    throw new Error(
      'run has no seeded admin; launch without --no-admin or pass --anonymous',
    );
  sessionCookie = await adminCookie();
  await context.addCookies([
    {
      name: 'commerceagent_session',
      value: sessionCookie,
      url: run.URL,
      httpOnly: true,
    },
  ]);
}
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});

const snap = async (name) => {
  const aria = await page.locator('body').ariaSnapshot();
  fs.writeFileSync(
    path.join(outDir, `${name}.aria.txt`),
    `${page.url()}\n${aria}\n`,
  );
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    fullPage: true,
  });
  log(`  snap ${name} @ ${page.url()}`);
};
let stepNo = 0;
const step = async (label, fn) => {
  stepNo += 1;
  log(`step ${stepNo}: ${label}`);
  await fn();
};
const api = async (method, p, body) => {
  const cookie = sessionCookie ?? (sessionCookie = await adminCookie());
  const res = await fetch(`${run.URL}${p}`, {
    method,
    headers: {
      cookie: `commerceagent_session=${cookie}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  log(`  api ${method} ${p} -> ${res.status}`);
  fs.appendFileSync(
    path.join(outDir, 'api.log'),
    `${method} ${p} -> ${res.status}\n${text}\n\n`,
  );
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON body */
  }
  return { status: res.status, json, text };
};

let failed = false;
try {
  const journey = (await import(journeyPath)).default;
  await journey({ page, run, step, snap, api, expect, log });
  log(`PASS ${journeyName}`);
} catch (error) {
  failed = true;
  log(
    `FAIL ${journeyName}: ${error instanceof Error ? error.message : String(error)}`,
  );
  await snap('failure').catch(() => {});
} finally {
  if (consoleErrors.length) {
    fs.writeFileSync(
      path.join(outDir, 'console-errors.txt'),
      consoleErrors.join('\n'),
    );
  }
  await browser.close();
}
console.log(`evidence: ${outDir}`);
process.exit(failed ? 1 : 0);
