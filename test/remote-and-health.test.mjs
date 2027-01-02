import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { one, open } from '../inventory.mjs';
import { bootstrapWebAdmin, checkNode24, server } from '../app.mjs';

function sendRaw(port, { method = 'GET', path = '/', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('checkNode24 validates >=24.22.3 <25 boundary accurately', () => {
  assert.equal(checkNode24('24.22.3').ok, true);
  assert.equal(checkNode24('24.24.0').ok, true);
  assert.equal(checkNode24('24.22.2').ok, false);
  assert.equal(checkNode24('23.11.0').ok, false);
  assert.equal(checkNode24('25.0.0').ok, false);
  assert.equal(checkNode24('26.13.1').ok, false);
});

test('healthz, control token protection, and opt-in Cloudflare remote access gate', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inventoryops-remote-'));
  const db = open(join(dir, 'test.sqlite'));
  const controlToken = randomBytes(24).toString('hex');
  let shutdownCalled = false;
  const service = server(db, { controlToken, onShutdown: () => { shutdownCalled = true; } });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const port = service.address().port;
  const localHost = `127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  // 1. Loopback /healthz returns operational metadata and remote is disabled by default.
  const health = await sendRaw(port, { path: '/healthz', headers: { Host: localHost } });
  assert.equal(health.status, 200);
  const healthJson = JSON.parse(health.body);
  assert.equal(healthJson.status, 'ok');
  assert.equal(healthJson.dbOk, true);
  assert.equal(healthJson.schemaVersion, 2);
  assert.equal(healthJson.remoteEnabled, false);

  // 2. Non-loopback host is rejected by default.
  const remoteHost = 'sample-tunnel.trycloudflare.com';
  const rejected = await sendRaw(port, { path: '/', headers: { Host: remoteHost, 'X-Forwarded-Proto': 'https' } });
  assert.equal(rejected.status, 400);

  // 3. Control endpoints reject missing/wrong token.
  const badCtrl = await sendRaw(port, {
    method: 'POST', path: '/__inventoryops_remote',
    headers: { Host: localHost, 'X-InventoryOps-Control-Token': 'wrong', 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false })
  });
  assert.equal(badCtrl.status, 403);

  // 4. Enable remote access with 256-bit key hash via control token.
  const rawKey = randomBytes(32).toString('base64url');
  const saltHex = randomBytes(16).toString('hex');
  const hashHex = createHash('sha256').update(`${saltHex}:${rawKey}`).digest('hex');
  const enableRes = await sendRaw(port, {
    method: 'POST', path: '/__inventoryops_remote',
    headers: { Host: localHost, 'X-InventoryOps-Control-Token': controlToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true, host: remoteHost, saltHex, hashHex })
  });
  assert.equal(enableRes.status, 200);

  // 5. Remote access rejects plain HTTP (missing X-Forwarded-Proto: https).
  const noHttps = await sendRaw(port, { path: '/', headers: { Host: remoteHost } });
  assert.equal(noHttps.status, 403);

  // 6. Remote /healthz returns minimal ok without leaking internal details.
  const remoteHealth = await sendRaw(port, { path: '/healthz', headers: { Host: remoteHost, 'X-Forwarded-Proto': 'https' } });
  assert.equal(remoteHealth.status, 200);
  assert.deepEqual(JSON.parse(remoteHealth.body), { status: 'ok' });

  // 7. Remote root shows 256-bit remote gate before login/setup; API returns 401.
  const gatePage = await sendRaw(port, { path: '/', headers: { Host: remoteHost, 'X-Forwarded-Proto': 'https' } });
  assert.equal(gatePage.status, 200);
  assert.match(gatePage.body, /Ingresa la clave remota/);
  const remoteApi = await sendRaw(port, { path: '/api/v1/products', headers: { Host: remoteHost, 'X-Forwarded-Proto': 'https' } });
  assert.equal(remoteApi.status, 401);

  // 8. Wrong key fails with 401; valid key sets Secure HttpOnly cookie and unlocks normal setup/login.
  const wrongKey = await sendRaw(port, {
    method: 'POST', path: '/remote-auth',
    headers: {
      Host: remoteHost, 'X-Forwarded-Proto': 'https',
      Origin: `https://${remoteHost}`, 'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ remote_key: 'invalid-key' }).toString()
  });
  assert.equal(wrongKey.status, 401);

  const validKey = await sendRaw(port, {
    method: 'POST', path: '/remote-auth',
    headers: {
      Host: remoteHost, 'X-Forwarded-Proto': 'https',
      Origin: `https://${remoteHost}`, 'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ remote_key: rawKey }).toString()
  });
  assert.equal(validKey.status, 303);
  const remoteCookieHeader = validKey.headers['set-cookie']?.[0] ?? '';
  assert.match(remoteCookieHeader, /inventory_remote=[a-f0-9]{64}/);
  assert.match(remoteCookieHeader, /HttpOnly; SameSite=Strict;.*Secure/);
  const remoteCookie = remoteCookieHeader.split(';')[0];

  // After passing remote gate, normal InventoryOps setup/login is still required.
  const afterGate = await sendRaw(port, {
    path: '/', headers: { Host: remoteHost, 'X-Forwarded-Proto': 'https', Cookie: remoteCookie }
  });
  assert.equal(afterGate.status, 200);
  assert.match(afterGate.body, /Configura tu espacio/);

  // 9. Disabling remote access revokes remote sessions and blocks remote host immediately.
  const disableRes = await sendRaw(port, {
    method: 'POST', path: '/__inventoryops_remote',
    headers: { Host: localHost, 'X-InventoryOps-Control-Token': controlToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false })
  });
  assert.equal(disableRes.status, 200);
  const afterRevoke = await sendRaw(port, {
    path: '/', headers: { Host: remoteHost, 'X-Forwarded-Proto': 'https', Cookie: remoteCookie }
  });
  assert.equal(afterRevoke.status, 400);

  // 10. Shutdown control endpoint invokes graceful shutdown handler.
  const shutdownRes = await sendRaw(port, {
    method: 'POST', path: '/__inventoryops_shutdown',
    headers: { Host: localHost, 'X-InventoryOps-Control-Token': controlToken }
  });
  assert.equal(shutdownRes.status, 200);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(shutdownCalled, true);
});

test('configuracion page exposes SQLite status and admin integrity verification without secrets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inventoryops-cfg-'));
  const db = open(join(dir, 'cfg.sqlite'));
  const service = server(db);
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const port = service.address().port;
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const setup = await fetch(`${base}/setup`, {
    method: 'POST', redirect: 'manual',
    headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'AdminCfg', password: 'SyntheticCfgPass2026!', demo: '1' })
  });
  assert.equal(setup.status, 303);
  const cookie = setup.headers.get('set-cookie').split(';')[0];

  const cfgHtml = await (await fetch(`${base}/configuracion`, { headers: { Cookie: cookie } })).text();
  assert.match(cfgHtml, /Estado de la base de datos/);
  assert.match(cfgHtml, /Conectada y operativa/);
  assert.match(cfgHtml, /SQLite integrado/);
  assert.match(cfgHtml, /Desactivado \(solo loopback\)/);

  const verifiedHtml = await (await fetch(`${base}/configuracion?verificar=1`, { headers: { Cookie: cookie } })).text();
  assert.match(verifiedHtml, /Integridad verificada/);
});

test('INVENTORYOPS_HTTPS_ONLY=1 redirects plain HTTP, sets HSTS and Secure cookies in web mode', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inventoryops-https-'));
  const db = open(join(dir, 'https.sqlite'));
  const service = server(db, {
    httpsOnly: true,
    deploymentMode: 'web',
    allowedHosts: ['inv.example.com']
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const port = service.address().port;
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  // Plain HTTP request redirects with 308 to HTTPS.
  const plain = await sendRaw(port, { path: '/catalogo', headers: { Host: 'inv.example.com' } });
  assert.equal(plain.status, 308);
  assert.equal(plain.headers.location, 'https://inv.example.com/catalogo');
  assert.match(plain.headers['strict-transport-security'], /max-age=31536000/);

  // Healthcheck remains accessible without redirect.
  const health = await sendRaw(port, { path: '/healthz', headers: { Host: 'inv.example.com' } });
  assert.equal(health.status, 200);

  // Proxied HTTPS request receives HSTS, Permissions-Policy, COOP, and Secure session cookie on setup.
  const setup = await sendRaw(port, {
    method: 'POST', path: '/setup',
    headers: {
      Host: 'inv.example.com',
      Origin: 'https://inv.example.com',
      'X-Forwarded-Proto': 'https',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ name: 'WebAdmin', password: 'SyntheticWebPass2026!' }).toString()
  });
  assert.equal(setup.status, 303);
  assert.match(setup.headers['strict-transport-security'], /preload/);
  assert.equal(setup.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
  assert.equal(setup.headers['cross-origin-opener-policy'], 'same-origin');
  const setCookie = setup.headers['set-cookie']?.[0] ?? '';
  assert.match(setCookie, /HttpOnly; SameSite=Strict;.*Secure/);

  // Error responses under HTTPS-only preserve HSTS and security headers.
  const badLogin = await sendRaw(port, {
    method: 'POST', path: '/login',
    headers: {
      Host: 'inv.example.com',
      Origin: 'https://inv.example.com',
      'X-Forwarded-Proto': 'https',
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ name: 'WebAdmin', password: 'WrongPassword123!' }).toString()
  });
  assert.equal(badLogin.status, 401);
  assert.match(badLogin.headers['strict-transport-security'], /max-age=31536000/);
});

test('bootstrapWebAdmin seeds admin idempotently and dynamic HTML responses support gzip', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inventoryops-boot-'));
  const db = open(join(dir, 'boot.sqlite'));
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const env = {
    INVENTORYOPS_ADMIN_USER: 'CloudAdmin',
    INVENTORYOPS_ADMIN_PASSWORD: 'CloudAdminPassword2026!',
    INVENTORYOPS_DEMO_MODE: '1'
  };
  assert.equal(bootstrapWebAdmin(db, env), true);
  assert.equal(bootstrapWebAdmin(db, env), false);

  const service = server(db);
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const port = service.address().port;
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
  });
  const base = `http://127.0.0.1:${port}`;
  const loginRes = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'CloudAdmin', password: 'CloudAdminPassword2026!' })
  });
  assert.equal(loginRes.status, 303);
  const cookie = loginRes.headers.get('set-cookie').split(';')[0];
  const gzRes = await sendRaw(port, {
    path: '/existencias',
    headers: { Host: `127.0.0.1:${port}`, Cookie: cookie, 'Accept-Encoding': 'gzip' }
  });
  assert.equal(gzRes.status, 200);
  assert.equal(gzRes.headers['content-encoding'], 'gzip');

  // Verify /api/v1/sku-series returns daily demand series for an existing SKU.
  const firstProduct = one(db, 'SELECT id FROM products ORDER BY id LIMIT 1');
  const seriesRes = await fetch(`${base}/api/v1/sku-series?product=${firstProduct.id}`, { headers: { Cookie: cookie } });
  assert.equal(seriesRes.status, 200);
  const seriesJson = await seriesRes.json();
  assert.equal(seriesJson.product, firstProduct.id);
  assert.ok(Array.isArray(seriesJson.daily));
});

test('opt-in demo-login creates non-admin operator session when enabled and rejects when disabled', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inventoryops-demo-'));
  const db = open(join(dir, 'demo.sqlite'));
  const disabledSvc = server(db, { demoMode: false });
  disabledSvc.listen(0, '127.0.0.1');
  await once(disabledSvc, 'listening');
  const disabledPort = disabledSvc.address().port;
  const disabledBase = `http://127.0.0.1:${disabledPort}`;

  const blocked = await fetch(`${disabledBase}/demo-login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: disabledBase, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: ''
  });
  assert.equal(blocked.status, 403);
  await new Promise(resolve => disabledSvc.close(resolve));

  const enabledSvc = server(db, { demoMode: true });
  enabledSvc.listen(0, '127.0.0.1');
  await once(enabledSvc, 'listening');
  const port = enabledSvc.address().port;
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise(resolve => enabledSvc.close(resolve));
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const loginPage = await (await fetch(`${base}/`)).text();
  assert.match(loginPage, /Entrar como Operador Demo/);
  assert.match(loginPage, /Guía rápida de uso/);

  const demoRes = await fetch(`${base}/demo-login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: ''
  });
  assert.equal(demoRes.status, 303);
  assert.equal(demoRes.headers.get('location'), '/');
  const cookie = demoRes.headers.get('set-cookie').split(';')[0];

  const homeRes = await fetch(`${base}/`, { headers: { Cookie: cookie } });
  assert.equal(homeRes.status, 200);
  const adminRes = await fetch(`${base}/admin`, { headers: { Cookie: cookie } });
  assert.equal(adminRes.status, 403);
});
