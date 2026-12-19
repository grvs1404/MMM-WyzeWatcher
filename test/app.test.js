'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { getConfig } = require('../src/config');

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

function testConfig(env = {}) {
  return getConfig({ PORT: '0', HOST: '127.0.0.1', ...env });
}

async function startApp(options = {}) {
  const app = createApp({
    config: testConfig(options.env),
    logger: silentLogger,
    createAccount: options.createAccount,
    hub: options.hub,
    frameAncestors: options.frameAncestors,
  });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { method = 'GET', body, cookie } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    const setCookie = res.headers.get('set-cookie');
    return {
      status: res.status,
      data,
      cookie: setCookie ? setCookie.split(';')[0] : null,
    };
  }

  async function close() {
    app.locals.context.close();
    await new Promise((resolve) => server.close(resolve));
  }

  return { app, base, request, close };
}

test('demo session selects four cameras and rejects a fifth', async (t) => {
  const ctx = await startApp();
  t.after(() => ctx.close());

  const status = await ctx.request('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.authenticated, false);
  assert.equal(status.data.maxCameras, 4);

  const demo = await ctx.request('/api/demo', { method: 'POST' });
  assert.equal(demo.status, 200);
  assert.equal(demo.data.demo, true);
  assert.equal(demo.data.cameras.length, 6);
  assert.equal(demo.data.cameras.filter((camera) => camera.online).length, 5);
  assert.equal(demo.data.selected.length, 4);
  assert.ok(demo.cookie);
  const cookie = demo.cookie;

  const ids = demo.data.cameras.map((camera) => camera.id);
  const tooMany = await ctx.request('/api/selection', {
    method: 'PUT',
    cookie,
    body: { cameraIds: ids.slice(0, 5) },
  });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error, /up to 4 cameras/);

  const swapped = [ids[0], ids[1], ids[2], ids[4]];
  const saved = await ctx.request('/api/selection', {
    method: 'PUT',
    cookie,
    body: { cameraIds: swapped },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.selected, swapped);
  assert.deepEqual(
    saved.data.cameras.filter((camera) => camera.selected).map((camera) => camera.name),
    ['Front Door', 'Driveway', 'Backyard', 'Side Gate'],
  );

  const unknown = await ctx.request('/api/selection', {
    method: 'PUT',
    cookie,
    body: { cameraIds: ['not-a-camera'] },
  });
  assert.equal(unknown.status, 400);

  const demoStream = await ctx.request(`/api/cameras/${ids[0]}/stream`, { cookie });
  assert.equal(demoStream.status, 400);

  const refreshed = await ctx.request('/api/cameras', { cookie });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.data.cameras.length, 6);
  assert.deepEqual(refreshed.data.selected, swapped);

  const logout = await ctx.request('/api/logout', { method: 'POST', cookie });
  assert.equal(logout.status, 200);
  const afterLogout = await ctx.request('/api/status', { cookie });
  assert.equal(afterLogout.data.authenticated, false);
});

test('real sign-in keeps credentials on the server and reports stream errors', async (t) => {
  const cameras = [
    { id: 'cam-a', name: 'Front Door', model: 'HL_CAM4', online: true },
    { id: 'cam-b', name: 'Driveway', model: 'HL_CAM4', online: true },
    { id: 'cam-c', name: 'Backyard', model: 'HL_CAM3', online: true },
    { id: 'cam-d', name: 'Garage', model: 'HL_CAM3', online: true },
    { id: 'cam-e', name: 'Side Gate', model: 'HL_CAM3', online: true },
    { id: 'cam-f', name: 'Patio', model: 'HL_CAM3', online: false },
  ];
  let receivedCredentials = null;

  class FakeAccount {
    constructor(credentials) {
      receivedCredentials = credentials;
      this.kind = 'wyze';
      this.username = credentials.email;
    }

    async connect() {
      return this.listCameras();
    }

    async refreshCameras() {
      return this.listCameras();
    }

    listCameras() {
      return cameras.map((camera) => ({ ...camera }));
    }

    getCamera(cameraId) {
      return cameras.find((camera) => camera.id === cameraId) || null;
    }

    async getSignalingInfo() {
      throw new Error('Camera is offline or did not return a signaling URL.');
    }
  }

  const ctx = await startApp({ createAccount: (credentials) => new FakeAccount(credentials) });
  t.after(() => ctx.close());

  const missing = await ctx.request('/api/login', {
    method: 'POST',
    body: { email: 'owner@example.com' },
  });
  assert.equal(missing.status, 400);

  const login = await ctx.request('/api/login', {
    method: 'POST',
    body: {
      email: 'owner@example.com',
      password: 'secret-password',
      keyId: 'key-id',
      apiKey: 'api-key',
    },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.authenticated, true);
  assert.equal(login.data.demo, false);
  assert.equal(login.data.email, 'owner@example.com');
  assert.equal(login.data.selected.length, 4);
  assert.equal(JSON.stringify(login.data).includes('secret-password'), false);
  assert.equal(JSON.stringify(login.data).includes('api-key'), false);
  assert.deepEqual(receivedCredentials, {
    email: 'owner@example.com',
    password: 'secret-password',
    keyId: 'key-id',
    apiKey: 'api-key',
  });
  const cookie = login.cookie;

  const unselected = await ctx.request('/api/cameras/cam-e/stream', { cookie });
  assert.equal(unselected.status, 403);

  const unknown = await ctx.request('/api/cameras/nope/stream', { cookie });
  assert.equal(unknown.status, 404);

  const failedStream = await ctx.request('/api/cameras/cam-a/stream', { cookie });
  assert.equal(failedStream.status, 502);
  assert.match(failedStream.data.error, /offline|video stream/i);

  const logout = await ctx.request('/api/logout', { method: 'POST', cookie });
  assert.equal(logout.status, 200);
  const afterLogout = await ctx.request('/api/cameras', { cookie });
  assert.equal(afterLogout.status, 401);
});

test('server credentials sign in automatically and cannot be signed out from the browser', async (t) => {
  class EnvAccount {
    constructor() {
      this.kind = 'wyze';
      this.username = 'kiosk@example.com';
    }

    async connect() {
      return this.listCameras();
    }

    async refreshCameras() {
      return this.listCameras();
    }

    listCameras() {
      return [{ id: 'cam-a', name: 'Front Door', model: 'HL_CAM4', online: true }];
    }

    getCamera(cameraId) {
      return cameraId === 'cam-a' ? { id: 'cam-a', name: 'Front Door', model: 'HL_CAM4', online: true } : null;
    }
  }

  const ctx = await startApp({
    env: {
      WYZE_EMAIL: 'kiosk@example.com',
      WYZE_PASSWORD: 'secret-password',
      WYZE_KEY_ID: 'key-id',
      WYZE_API_KEY: 'api-key',
    },
    createAccount: () => new EnvAccount(),
  });
  t.after(() => ctx.close());

  const status = await ctx.request('/api/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.authenticated, true);
  assert.equal(status.data.managed, true);
  assert.deepEqual(status.data.selected, ['cam-a']);
  assert.ok(status.cookie);

  const logout = await ctx.request('/api/logout', { method: 'POST', cookie: status.cookie });
  assert.equal(logout.status, 409);
});

test('framing stays limited to the app unless an embed origin is set', async (t) => {
  const standalone = await startApp();
  t.after(() => standalone.close());
  const home = await fetch(`${standalone.base}/`);
  await home.text();
  assert.equal(home.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'self';/);

  const embedded = await startApp({
    frameAncestors: ['http://mirror.local:8080/ignored-path', 'not a url', 'javascript:alert(1)'],
  });
  t.after(() => embedded.close());
  const framed = await fetch(`${embedded.base}/`);
  await framed.text();
  assert.equal(framed.headers.get('x-frame-options'), null);
  assert.match(
    framed.headers.get('content-security-policy'),
    /frame-ancestors 'self' http:\/\/mirror\.local:8080;/,
  );
});
