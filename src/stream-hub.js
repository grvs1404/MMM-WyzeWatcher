'use strict';

const { CameraStream } = require('./camera-stream');

/**
 * Keeps at most one live upstream stream per (session, camera). Removed
 * cameras and signed-out sessions are stopped right away.
 */
class StreamHub {
  constructor(options = {}) {
    this.ffmpegPath = options.ffmpegPath;
    this.substream = options.substream !== false;
    this.relay = options.relay === 'never' ? 'never' : 'auto';
    this.fps = Number(options.fps) || 4;
    this.logger = options.logger || console;
    this.streams = new Map();
  }

  _key(sessionId, cameraId) {
    return `${sessionId}:${cameraId}`;
  }

  async subscribe({ sessionId, account, camera }, cameraId, res) {
    const cameraIdValue = String(cameraId);
    const key = this._key(sessionId, cameraIdValue);
    let stream = this.streams.get(key);
    if (!stream) {
      stream = new CameraStream({
        account,
        cameraId: cameraIdValue,
        cameraName: camera ? camera.name : 'Camera',
        sessionId,
        ffmpegPath: this.ffmpegPath,
        substream: this.substream,
        relay: this.relay,
        fps: this.fps,
        logger: this.logger,
        onFinished: (finished) => {
          if (this.streams.get(key) === finished) this.streams.delete(key);
        },
      });
      this.streams.set(key, stream);
      stream.start();
    }
    await stream.attach(res);
  }

  stopCamera(sessionId, cameraId) {
    const key = this._key(sessionId, String(cameraId));
    const stream = this.streams.get(key);
    if (!stream) return;
    this.streams.delete(key);
    stream.stop();
  }

  stopSession(sessionId) {
    const prefix = `${sessionId}:`;
    for (const [key, stream] of Array.from(this.streams.entries())) {
      if (!key.startsWith(prefix)) continue;
      this.streams.delete(key);
      stream.stop();
    }
  }

  stopAll() {
    for (const [key, stream] of Array.from(this.streams.entries())) {
      this.streams.delete(key);
      stream.stop();
    }
  }

  get(sessionId, cameraId) {
    return this.streams.get(this._key(sessionId, String(cameraId))) || null;
  }

  count() {
    return this.streams.size;
  }
}

module.exports = { StreamHub };
