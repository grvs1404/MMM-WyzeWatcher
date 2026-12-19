'use strict';

const { getConfig } = require('./config');
const { createApp } = require('./app');

const DEFAULT_PORT = 3010;
const DEFAULT_HOST = '127.0.0.1';

function normalizeOrigin(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch (_) {
    return null;
  }
}

function readPort(value) {
  const text = typeof value === 'string' ? value.trim() : value;
  if (typeof text !== 'number' && typeof text !== 'string') return DEFAULT_PORT;
  const port = text === '' ? NaN : Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return DEFAULT_PORT;
  return port;
}

function readHost(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_HOST;
}

function startErrorMessage(err, port) {
  if (err && err.code === 'EADDRINUSE') {
    return `Port ${port} is already in use. Set "port" in the MMM-WyzeWatcher config to a free port.`;
  }
  if (err && err.code === 'EACCES') {
    return `Port ${port} needs more permission. Set "port" in the MMM-WyzeWatcher config to a port above 1023.`;
  }
  return `WyzeWatcher could not start${err && err.message ? `: ${err.message}` : '.'}`;
}

// Starts the same Express app that standalone mode uses. The wrapper shows it
// in one frame, and only the added MagicMirror origins may frame it.
function createEmbedServer() {
  const origins = new Set();
  let current = null;

  function addFrameAncestor(origin) {
    const normalized = normalizeOrigin(origin);
    if (normalized) origins.add(normalized);
    return normalized;
  }

  function closeContext(entry) {
    try {
      if (entry.context && typeof entry.context.close === 'function') entry.context.close();
    } catch (_) {
      // Ignore cleanup errors.
    }
  }

  function start(settings = {}) {
    if (current) return current.ready;

    const port = readPort(settings.port);
    const host = readHost(settings.host);
    const entry = { server: null, context: null, ready: null };
    current = entry;

    entry.ready = new Promise((resolve, reject) => {
      function fail(err) {
        if (current === entry) current = null;
        closeContext(entry);
        reject(new Error(startErrorMessage(err, port)));
      }

      let server;
      try {
        const app = createApp({
          config: { ...getConfig(), port, host },
          frameAncestors: () => Array.from(origins),
        });
        entry.context = app.locals.context;
        server = app.listen(port, host);
      } catch (err) {
        fail(err);
        return;
      }

      entry.server = server;
      const onStartError = (err) => fail(err);
      server.once('error', onStartError);
      server.once('listening', () => {
        server.removeListener('error', onStartError);
        server.on('error', (err) => console.error(`[MMM-WyzeWatcher] Server error: ${err.message}`));
        resolve({ port: server.address().port, host });
      });
    });

    return entry.ready;
  }

  async function stop() {
    const entry = current;
    current = null;
    if (!entry) return;

    try {
      await entry.ready;
    } catch (_) {
      return;
    }

    closeContext(entry);
    await new Promise((resolve) => {
      entry.server.close(resolve);
      entry.server.closeAllConnections();
    });
  }

  return { addFrameAncestor, start, stop };
}

module.exports = { createEmbedServer };
