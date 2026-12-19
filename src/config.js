'use strict';

const path = require('node:path');

const MAX_CAMERAS = 4;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function loadEnvFile() {
  try {
    process.loadEnvFile(path.join(__dirname, '..', '.env'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn('[config] Could not read .env:', err.message);
    }
  }
}

function readEnvCredentials(env) {
  const credentials = {
    email: String(env.WYZE_EMAIL || '').trim(),
    password: String(env.WYZE_PASSWORD || ''),
    keyId: String(env.WYZE_KEY_ID || '').trim(),
    apiKey: String(env.WYZE_API_KEY || '').trim(),
  };
  const complete = Boolean(credentials.email && credentials.password && credentials.keyId && credentials.apiKey);
  return complete ? credentials : null;
}

function getConfig(env = process.env) {
  return {
    port: clamp(env.PORT, 1, 65535, 3000),
    host: env.HOST || '0.0.0.0',
    maxCameras: MAX_CAMERAS,
    sessionTtlMs: SESSION_TTL_MS,
    envCredentials: readEnvCredentials(env),
    stream: {
      substream: String(env.WYZE_SUBSTREAM || 'true').toLowerCase() !== 'false',
      relay: env.WYZE_RELAY === 'never' ? 'never' : 'auto',
      fps: clamp(env.STREAM_FPS, 1, 10, 4),
    },
  };
}

module.exports = { MAX_CAMERAS, SESSION_TTL_MS, getConfig, loadEnvFile };
