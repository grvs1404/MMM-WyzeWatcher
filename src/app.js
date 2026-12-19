'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { getConfig } = require('./config');
const { WyzeAccount } = require('./wyze-account');
const { DemoAccount } = require('./demo-account');
const { StreamHub } = require('./stream-hub');
const { HttpError, describeLoginError, describeStreamError } = require('./errors');

const COOKIE_NAME = 'wyzewatcher_sid';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function readFrameAncestors(source) {
  let values = [];
  try {
    values = typeof source === 'function' ? source() : Array.isArray(source) ? source : [];
  } catch (_) {
    values = [];
  }
  const sources = new Set(["'self'"]);
  for (const value of values) {
    let url;
    try {
      url = new URL(String(value));
    } catch (_) {
      continue;
    }
    if (url.protocol === 'http:' || url.protocol === 'https:') sources.add(url.origin);
  }
  return Array.from(sources);
}

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(value);
    } catch (_) {
      cookies[key] = value;
    }
  }
  return cookies;
}

function sessionCookie(req, value, maxAgeSeconds) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (maxAgeSeconds <= 0) {
    parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  if (req.secure) parts.push('Secure');
  return parts.join('; ');
}

function createApp(options = {}) {
  const config = options.config || getConfig();
  const logger = options.logger || console;
  const hub = options.hub || new StreamHub({
    substream: config.stream.substream,
    relay: config.stream.relay,
    fps: config.stream.fps,
    ffmpegPath: options.ffmpegPath,
    logger,
  });
  const createAccount = options.createAccount || ((credentials) => new WyzeAccount(credentials, {
    substream: config.stream.substream,
  }));

  const sessions = new Map();
  const envState = { session: null, promise: null, error: null, lastFailAt: 0 };

  function setSessionCookie(req, res, session) {
    const maxAge = Math.floor(config.sessionTtlMs / 1000);
    res.setHeader('Set-Cookie', sessionCookie(req, session.id, maxAge));
  }

  function clearSessionCookie(req, res) {
    res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
  }

  function createSession(account, flags = {}) {
    const now = Date.now();
    const session = {
      id: crypto.randomBytes(24).toString('hex'),
      account,
      demo: Boolean(flags.demo),
      managed: Boolean(flags.managed),
      selected: [],
      createdAt: now,
      expiresAt: flags.managed ? Infinity : now + config.sessionTtlMs,
    };
    sessions.set(session.id, session);
    return session;
  }

  function destroySession(session) {
    if (!session) return;
    sessions.delete(session.id);
    hub.stopSession(session.id);
    if (envState.session === session) {
      envState.session = null;
      envState.promise = null;
    }
    if (session.account && typeof session.account.disconnect === 'function') {
      try {
        session.account.disconnect();
      } catch (_) {
        // Ignore cleanup errors.
      }
    }
  }

  function autoSelect(session) {
    session.selected = session.account
      .listCameras()
      .filter((camera) => camera.online)
      .slice(0, config.maxCameras)
      .map((camera) => camera.id);
  }

  async function ensureEnvSession() {
    if (!config.envCredentials) return null;
    if (envState.session && sessions.has(envState.session.id)) return envState.session;
    if (envState.promise) return envState.promise;
    if (envState.error && Date.now() - envState.lastFailAt < 20000) return null;

    envState.promise = (async () => {
      const account = createAccount(config.envCredentials);
      await account.connect();
      const session = createSession(account, { managed: true });
      autoSelect(session);
      envState.session = session;
      envState.error = null;
      logger.info('[auth] Automatic sign-in with server credentials succeeded.');
      return session;
    })()
      .catch((err) => {
        envState.error = describeLoginError(err);
        envState.lastFailAt = Date.now();
        logger.warn(`[auth] Automatic sign-in failed: ${err.message}`);
        return null;
      })
      .finally(() => {
        envState.promise = null;
      });

    return envState.promise;
  }

  function getSession(req) {
    const id = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (!id) return null;
    const session = sessions.get(id);
    if (!session) return null;
    if (!session.managed && session.expiresAt <= Date.now()) {
      destroySession(session);
      return null;
    }
    return session;
  }

  function cameraList(session) {
    const selected = new Set(session.selected);
    return session.account.listCameras().map((camera) => ({
      ...camera,
      selected: selected.has(camera.id),
    }));
  }

  function sessionPayload(session) {
    return {
      configured: true,
      authenticated: true,
      demo: session.demo,
      managed: session.managed,
      email: session.account.username || '',
      maxCameras: config.maxCameras,
      selected: [...session.selected],
      cameras: cameraList(session),
    };
  }

  function requireSession(req) {
    const session = getSession(req);
    if (!session) throw new HttpError(401, 'Your session ended. Sign in again.');
    return session;
  }

  function getBody(req) {
    return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  }

  function readCredentials(req) {
    const body = getBody(req);
    const credentials = {
      email: typeof body.email === 'string' ? body.email.trim() : '',
      password: typeof body.password === 'string' ? body.password : '',
      keyId: typeof body.keyId === 'string' ? body.keyId.trim() : '',
      apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim() : '',
    };
    if (!credentials.email || !credentials.password) {
      throw new HttpError(400, 'Enter your Wyze email and password.');
    }
    if (!credentials.keyId || !credentials.apiKey) {
      throw new HttpError(400, 'Enter both the API ID and the API key from the Wyze Developer Console.');
    }
    return credentials;
  }

  function loginErrorStatus(err) {
    const code = err && err.code;
    if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN' || code === 'ECONNRESET') {
      return 502;
    }
    return 401;
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    const frameAncestors = readFrameAncestors(options.frameAncestors);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (frameAncestors.length === 1) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors ${frameAncestors.join(' ')}; base-uri 'self'; form-action 'self'`,
    );
    next();
  });

  app.use(express.json({ limit: '16kb' }));

  app.get('/api/status', async (req, res) => {
    let session = getSession(req);
    if (!session && config.envCredentials) {
      session = await ensureEnvSession();
      if (session) setSessionCookie(req, res, session);
    }
    if (!session) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        configured: true,
        authenticated: false,
        maxCameras: config.maxCameras,
        autoLoginError: envState.error || null,
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(sessionPayload(session));
  });

  app.post('/api/login', async (req, res) => {
    const credentials = readCredentials(req);
    const previous = getSession(req);
    if (previous) destroySession(previous);
    else if (envState.session) destroySession(envState.session);

    let account;
    try {
      account = createAccount(credentials);
      await account.connect();
    } catch (err) {
      logger.warn(`[auth] Sign-in failed: ${err.message}`);
      throw new HttpError(loginErrorStatus(err), describeLoginError(err));
    }

    const session = createSession(account);
    autoSelect(session);
    setSessionCookie(req, res, session);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(sessionPayload(session));
  });

  app.post('/api/demo', (req, res) => {
    const previous = getSession(req);
    if (previous) destroySession(previous);
    else if (envState.session) destroySession(envState.session);

    const session = createSession(new DemoAccount(), { demo: true });
    autoSelect(session);
    setSessionCookie(req, res, session);
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(sessionPayload(session));
  });

  app.post('/api/logout', (req, res) => {
    const session = requireSession(req);
    if (session.managed) {
      throw new HttpError(409, 'This mirror signs in with the server credentials. Remove them from the server to sign out.');
    }
    destroySession(session);
    clearSessionCookie(req, res);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/cameras', async (req, res) => {
    const session = requireSession(req);
    let cameras;
    try {
      cameras = await session.account.refreshCameras();
    } catch (err) {
      logger.warn(`[cameras] Refresh failed: ${err.message}`);
      throw new HttpError(502, 'Could not refresh the camera list from Wyze. Try again.');
    }
    const ids = new Set(cameras.map((camera) => camera.id));
    for (const removedId of session.selected.filter((id) => !ids.has(id))) {
      hub.stopCamera(session.id, removedId);
    }
    session.selected = session.selected.filter((id) => ids.has(id));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      demo: session.demo,
      selected: [...session.selected],
      cameras: cameraList(session),
    });
  });

  app.put('/api/selection', (req, res) => {
    const session = requireSession(req);
    const body = getBody(req);
    if (!Array.isArray(body.cameraIds) || body.cameraIds.some((id) => typeof id !== 'string')) {
      throw new HttpError(400, 'Send a list of camera IDs.');
    }
    const unique = [];
    for (const id of body.cameraIds) {
      if (!unique.includes(id)) unique.push(id);
    }
    if (unique.length > config.maxCameras) {
      throw new HttpError(400, `You can show up to ${config.maxCameras} cameras at once.`);
    }
    for (const id of unique) {
      if (!session.account.getCamera(id)) {
        throw new HttpError(400, 'One of those cameras is not on this account.');
      }
    }
    for (const removedId of session.selected.filter((id) => !unique.includes(id))) {
      hub.stopCamera(session.id, removedId);
    }
    session.selected = unique;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      demo: session.demo,
      selected: [...session.selected],
      cameras: cameraList(session),
    });
  });

  app.get('/api/cameras/:id/stream', async (req, res) => {
    const session = requireSession(req);
    const cameraId = String(req.params.id);
    const camera = session.account.getCamera(cameraId);
    if (!camera) throw new HttpError(404, 'Camera not found on this account.');
    if (!session.selected.includes(cameraId)) {
      throw new HttpError(403, 'Choose this camera before opening its stream.');
    }
    if (session.demo) {
      throw new HttpError(400, 'Demo cameras play in the browser and do not use a live stream.');
    }

    try {
      await hub.subscribe({
        sessionId: session.id,
        account: session.account,
        camera,
      }, cameraId, res);
    } catch (err) {
      if (err) logger.warn(`[stream] ${cameraId}: ${err.message}`);
      if (res.headersSent || res.writableEnded || res.destroyed) {
        if (!res.writableEnded && !res.destroyed) res.end();
        return;
      }
      res.status(502).json({ error: describeStreamError(err) });
    }
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  app.use(express.static(PUBLIC_DIR, {
    index: 'index.html',
    etag: true,
    maxAge: 0,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}fonts${path.sep}`) || filePath.includes(`${path.sep}demo${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=3600');
      }
    },
  }));

  app.use((err, req, res, next) => {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err && err.type === 'entity.too.large') {
      res.status(413).json({ error: 'The request is too large.' });
      return;
    }
    if (err && (err.type === 'entity.parse.failed' || err.status === 400)) {
      res.status(400).json({ error: 'The request is not valid JSON.' });
      return;
    }
    logger.error('[server] Unexpected error:', err);
    res.status(500).json({ error: 'Something went wrong on the mirror server.' });
  });

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const session of Array.from(sessions.values())) {
      if (!session.managed && session.expiresAt <= now) destroySession(session);
    }
  }, 10 * 60 * 1000);
  cleanupTimer.unref();

  app.locals.context = {
    sessions,
    hub,
    envState,
    ensureEnvSession,
    config,
    destroySession,
    close() {
      clearInterval(cleanupTimer);
      hub.stopAll();
      sessions.clear();
    },
  };

  return app;
}

module.exports = { createApp };
