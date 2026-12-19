'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const Module = require('node:module');
const { createEmbedServer } = require('../src/embed-server');

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function closeNetServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

function loadNodeHelper() {
  const originalLoad = Module._load;
  Module._load = function load(request) {
    if (request === 'node_helper') {
      return {
        create(definition) {
          return class {
            constructor() {
              this.name = 'MMM-WyzeWatcher';
              Object.assign(this, definition);
            }
          };
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };

  try {
    delete require.cache[require.resolve('../node_helper')];
    return require('../node_helper');
  } finally {
    Module._load = originalLoad;
  }
}

function startHelper() {
  const Helper = loadNodeHelper();
  const helper = new Helper();
  helper.messages = [];
  helper.sendSocketNotification = (notification, payload) => {
    helper.messages.push({ notification, payload });
  };
  helper.start();
  return helper;
}

test('embedded server lets added origins frame it and restarts cleanly', async (t) => {
  const port = await freePort();
  const embed = createEmbedServer();
  t.after(() => embed.stop());

  assert.equal(embed.addFrameAncestor('http://mirror.local:8080/launcher?x=1'), 'http://mirror.local:8080');
  assert.equal(embed.addFrameAncestor('http://mirror.local:8080'), 'http://mirror.local:8080');
  assert.equal(embed.addFrameAncestor('javascript:alert(1)'), null);
  assert.equal(embed.addFrameAncestor('not a url'), null);

  assert.deepEqual(await embed.start({ port, host: '127.0.0.1' }), { port, host: '127.0.0.1' });
  assert.deepEqual(await embed.start({ port: 1, host: '0.0.0.0' }), { port, host: '127.0.0.1' });

  const home = await fetch(`http://127.0.0.1:${port}/`);
  await home.text();
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('x-frame-options'), null);
  assert.match(
    home.headers.get('content-security-policy'),
    /frame-ancestors 'self' http:\/\/mirror\.local:8080;/,
  );

  await embed.stop();
  assert.deepEqual(await embed.start({ port, host: '127.0.0.1' }), { port, host: '127.0.0.1' });
  await embed.stop();
});

test('embedded server reports a port conflict and can start after the port is free', async (t) => {
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', resolve);
  });
  const port = blocker.address().port;
  const embed = createEmbedServer();
  t.after(() => embed.stop());
  t.after(() => closeNetServer(blocker));

  await assert.rejects(embed.start({ port, host: '127.0.0.1' }), /is already in use/);
  await closeNetServer(blocker);

  assert.deepEqual(await embed.start({ port, host: '127.0.0.1' }), { port, host: '127.0.0.1' });
  await embed.stop();
});

test('node helper starts one server for concurrent clients and adds each origin', async (t) => {
  const helper = startHelper();
  t.after(() => helper.stop());
  const port = await freePort();

  await Promise.all([
    helper.socketNotificationReceived('WYZE_START', {
      port,
      host: '127.0.0.1',
      parentOrigin: 'http://localhost:8080',
    }),
    helper.socketNotificationReceived('WYZE_START', {
      port,
      host: '127.0.0.1',
      parentOrigin: 'http://192.168.1.20:8080',
    }),
  ]);

  assert.equal(helper.messages.length, 2);
  for (const message of helper.messages) {
    assert.equal(message.notification, 'WYZE_SERVER_READY');
    assert.deepEqual(message.payload, { port, host: '127.0.0.1' });
  }

  const home = await fetch(`http://127.0.0.1:${port}/`);
  await home.text();
  const csp = home.headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors 'self' [^;]*http:\/\/localhost:8080/);
  assert.match(csp, /frame-ancestors 'self' [^;]*http:\/\/192\.168\.1\.20:8080/);

  await helper.stop();
});

test('node helper rejects an invalid MagicMirror origin', async (t) => {
  const helper = startHelper();
  t.after(() => helper.stop());

  const result = helper.socketNotificationReceived('WYZE_START', {
    port: 1,
    parentOrigin: 'not an origin',
  });

  assert.equal(result, undefined);
  assert.equal(helper.messages.length, 1);
  assert.equal(helper.messages[0].notification, 'WYZE_SERVER_ERROR');
  assert.match(helper.messages[0].payload.message, /invalid MagicMirror address/);
});
