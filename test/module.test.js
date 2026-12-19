'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MODULE_PATH = path.join(__dirname, '..', 'MMM-WyzeWatcher.js');

function makeElement(tagName) {
  return {
    tagName: String(tagName).toUpperCase(),
    className: '',
    children: [],
    textContent: '',
    src: '',
    title: '',
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    setAttribute() {},
  };
}

function loadModule(origin) {
  const url = new URL(origin);
  let definition = null;
  const context = {
    Module: {
      register(name, value) {
        definition = { name, ...value };
      },
    },
    window: {
      location: {
        origin: url.origin,
        hostname: url.hostname,
      },
    },
    document: {
      createElement: makeElement,
    },
  };
  vm.runInNewContext(fs.readFileSync(MODULE_PATH, 'utf8'), context, { filename: MODULE_PATH });
  assert.ok(definition, 'The module must call Module.register.');
  return definition;
}

function createInstance(origin) {
  const definition = loadModule(origin);
  const sent = [];
  const updates = [];
  const instance = Object.assign({}, definition, {
    config: { ...definition.defaults },
    sendSocketNotification(notification, payload) {
      sent.push({ notification, payload });
    },
    updateDom(speed) {
      updates.push(speed);
    },
  });
  return { instance, sent, updates };
}

function collectText(node) {
  let text = node.textContent || '';
  for (const child of node.children || []) text += ' ' + collectText(child);
  return text.trim();
}

test('MagicMirror module asks the helper to start and shows the shared UI in one frame', () => {
  const { instance, sent, updates } = createInstance('http://localhost:8080');

  assert.equal(instance.name, 'MMM-WyzeWatcher');
  assert.deepEqual(instance.config, { port: 3010, host: '127.0.0.1' });
  assert.equal(instance.getHeader(), null);
  assert.deepEqual(Array.from(instance.getStyles()), ['MMM-WyzeWatcher.css']);

  instance.start();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].notification, 'WYZE_START');
  assert.deepEqual({ ...sent[0].payload }, {
    port: 3010,
    host: '127.0.0.1',
    parentOrigin: 'http://localhost:8080',
  });

  let view = instance.getDom();
  assert.match(collectText(view), /Starting WyzeWatcher/);

  instance.socketNotificationReceived('WYZE_SERVER_READY', { port: 3011, host: '127.0.0.1' });
  assert.deepEqual(updates, [0]);

  view = instance.getDom();
  const frame = view.children[0];
  assert.equal(frame.tagName, 'IFRAME');
  assert.equal(frame.className, 'wyzewatcher-frame');
  assert.equal(frame.src, 'http://localhost:3011/');
  assert.equal(frame.title, 'WyzeWatcher camera mirror');

  instance.socketNotificationReceived('WYZE_SERVER_ERROR', { message: 'Port 3011 is already in use.' });
  view = instance.getDom();
  assert.match(collectText(view), /Port 3011 is already in use/);
});

test('MagicMirror module explains the host setting for a remote browser', () => {
  const { instance } = createInstance('http://192.168.1.20:8080');
  instance.start();

  instance.socketNotificationReceived('WYZE_SERVER_READY', { port: 3010, host: '127.0.0.1' });
  let view = instance.getDom();
  assert.equal(view.children[0].tagName, 'DIV');
  assert.match(collectText(view), /"host": "0\.0\.0\.0"/);

  instance.socketNotificationReceived('WYZE_SERVER_READY', { port: 3010, host: '0.0.0.0' });
  view = instance.getDom();
  const frame = view.children[0];
  assert.equal(frame.tagName, 'IFRAME');
  assert.equal(frame.src, 'http://192.168.1.20:3010/');
});
