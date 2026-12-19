'use strict';

const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const { JpegStreamParser } = require('./mjpeg');

const SIGNAL_OPEN_TIMEOUT_MS = 12000;
const SIGNAL_ANSWER_TIMEOUT_MS = 15000;
const FIRST_FRAME_TIMEOUT_MS = 25000;
const MJPEG_BOUNDARY = 'wyzeframe';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Callers may not await this promise before it rejects (for example, if a
  // stream fails before any browser connects). Mark it handled.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    if (typeof timer.unref === 'function') timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

function resolveFfmpeg(configured) {
  if (configured) return configured;
  try {
    const ffmpegStatic = require('ffmpeg-static');
    if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  } catch (_) {
    // Fall through to a system install.
  }
  return 'ffmpeg';
}

function h264Codecs(RTCRtpCodecParameters) {
  return [
    new RTCRtpCodecParameters({
      mimeType: 'video/H264',
      clockRate: 90000,
      rtcpFeedback: [
        { type: 'nack' },
        { type: 'nack', parameter: 'pli' },
        { type: 'goog-remb' },
      ],
      parameters: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f',
    }),
  ];
}

function pickFreeUdpPort() {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', reject);
    socket.bind(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

function writeSdpFile(rtpPort) {
  const sdp = [
    'v=0',
    'o=- 0 0 IN IP4 127.0.0.1',
    's=WyzeWatcher',
    'c=IN IP4 127.0.0.1',
    't=0 0',
    `m=video ${rtpPort} RTP/AVP 96`,
    'a=rtpmap:96 H264/90000',
    'a=fmtp:96 packetization-mode=1',
    '',
  ].join('\n');
  const sdpPath = path.join(os.tmpdir(), `wyzewatcher-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sdp`);
  fs.writeFileSync(sdpPath, sdp);
  return sdpPath;
}

function normalizeBundle(bundle) {
  let signalingUrl = bundle && bundle.signalingUrl;
  if (typeof signalingUrl === 'string' && signalingUrl.includes('%25')) {
    try {
      signalingUrl = decodeURIComponent(signalingUrl);
    } catch (_) {
      // Keep the original URL if it is not valid percent-encoding.
    }
  }
  const iceServers = ((bundle && bundle.iceServers) || [])
    .map((server) => {
      if (!server || !(server.url || server.urls)) return null;
      const out = { urls: server.urls || server.url };
      if (server.username) out.username = server.username;
      if (server.credential) out.credential = server.credential;
      return out;
    })
    .filter(Boolean);
  return { signalingUrl, iceServers };
}

function sendSignal(action, payload, recipientClientId = 'MASTER') {
  const ws = this.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({
    action,
    messagePayload: Buffer.from(JSON.stringify(payload)).toString('base64'),
    recipientClientId,
  }));
}

function parseSignal(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const envelope = JSON.parse(raw);
    const type = envelope.messageType || envelope.action;
    if (!type) return null;
    let payload = null;
    if (envelope.messagePayload) {
      try {
        payload = JSON.parse(Buffer.from(envelope.messagePayload, 'base64').toString('utf8'));
      } catch (_) {
        return null;
      }
    }
    return { type, payload };
  } catch (_) {
    return null;
  }
}

/**
 * One live camera feed. A single WebRTC session is shared by all browser
 * viewers of this camera. RTP video is sent to a local FFmpeg process, which
 * turns it into JPEG frames that are fanned out as an MJPEG stream.
 */
class CameraStream {
  constructor(options) {
    this.account = options.account;
    this.cameraId = options.cameraId;
    this.cameraName = options.cameraName || 'Camera';
    this.sessionId = options.sessionId;
    this.ffmpegPath = resolveFfmpeg(options.ffmpegPath);
    this.substream = options.substream !== false;
    this.relay = options.relay === 'never' ? 'never' : 'auto';
    this.fps = Math.min(10, Math.max(1, Number(options.fps) || 4));
    this.logger = options.logger || console;
    this.onFinished = options.onFinished || (() => {});

    this.subscribers = new Set();
    this.waiters = new Set();
    this.done = deferred();
    this.firstFrame = deferred();
    this.answer = deferred();
    this.started = false;
    this.ready = false;
    this.failed = false;
    this.stopping = false;
    this.answered = false;
    this.firstFrameSeen = false;
    this.pendingCandidates = [];
    this.lastFrame = null;
    this.lastFrameAt = 0;
    this.error = null;
    this._cleaned = false;

    this.ws = null;
    this.pc = null;
    this.ffmpeg = null;
    this.ffmpegStderr = '';
    this.fwdSock = null;
    this.sdpPath = null;
    this.rtpPort = null;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this._run();
  }

  async _run() {
    try {
      await this._negotiate();
      await withTimeout(
        this.firstFrame.promise,
        FIRST_FRAME_TIMEOUT_MS,
        'Timed out waiting for the camera video.',
      );
      if (this.stopping || this.failed) return;
      this.ready = true;
      this.logger.info(`[stream ${this.cameraId}] live (${this.cameraName})`);
      await this.done.promise;
    } catch (err) {
      if (!this.stopping) {
        this.logger.warn(`[stream ${this.cameraId}] ${err.message}`);
        this._fail(err);
      }
    } finally {
      await this._teardown();
      this.onFinished(this);
    }
  }

  async _negotiate() {
    const info = await this.account.getSignalingInfo(this.cameraId);
    if (this.stopping || this.failed) return;

    const bundle = normalizeBundle(info);
    if (!bundle.signalingUrl) {
      throw new Error('Camera is offline or did not return a signaling URL.');
    }
    const iceServers = bundle.iceServers;

    let RTCPeerConnection;
    let RTCRtpCodecParameters;
    try {
      ({ RTCPeerConnection, RTCRtpCodecParameters } = require('werift'));
    } catch (err) {
      throw new Error('WebRTC support is missing. Run npm install again.');
    }

    this.rtpPort = await pickFreeUdpPort();
    if (this.stopping) return;

    this.pc = new RTCPeerConnection({
      iceServers,
      codecs: { video: h264Codecs(RTCRtpCodecParameters) },
    });
    this.pc.addTransceiver('video', { direction: 'recvonly' });
    this.pc.onTrack.subscribe((track) => {
      track.onReceiveRtp.subscribe((rtp) => {
        // Start FFmpeg only when video really arrives. An SDP-only input has
        // no frame size yet, so starting it before the first RTP packet can
        // make FFmpeg exit before the WebRTC connection is ready.
        this._ensureDecoder();
        if (!this.fwdSock || this.rtpPort === null) return;
        try {
          this.fwdSock.send(rtp.serialize(), this.rtpPort, '127.0.0.1');
        } catch (_) {
          // Drop a packet rather than break the receive loop.
        }
      });
    });
    this.pc.onIceCandidate.subscribe((candidate) => {
      if (candidate && candidate.candidate) {
        this._sendSignal('ICE_CANDIDATE', candidate);
      }
    });
    if (this.pc.connectionStateChange && typeof this.pc.connectionStateChange.subscribe === 'function') {
      this.pc.connectionStateChange.subscribe((state) => {
        if (state === 'failed' && !this.stopping) {
          this._fail(new Error('WebRTC connection failed.'));
        }
      });
    }

    this.ws = new WebSocket(bundle.signalingUrl);
    this.ws.on('message', (raw) => this._onSignal(raw.toString()));
    this.ws.on('error', () => {
      this._fail(new Error('Camera signaling connection failed.'));
    });
    this.ws.on('close', (code) => {
      if (!this.stopping && !this.failed) {
        this._fail(new Error(`Camera signaling closed (${code}).`));
      }
    });

    await this._waitForSocketOpen(SIGNAL_OPEN_TIMEOUT_MS);
    if (this.stopping || this.failed) return;

    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this._sendSignal('SDP_OFFER', { type: 'offer', sdp: this.pc.localDescription.sdp });

    await withTimeout(
      this.answer.promise,
      SIGNAL_ANSWER_TIMEOUT_MS,
      'Timed out waiting for the camera to answer.',
    );
  }

  _ensureDecoder() {
    if (this.ffmpeg || this.stopping || this.failed || this.rtpPort === null) return;
    try {
      this.ffmpegStderr = '';
      this.sdpPath = writeSdpFile(this.rtpPort);
      const scale = `fps=${this.fps},scale=1280:-2:force_original_aspect_ratio=decrease`;
      this.ffmpeg = spawn(this.ffmpegPath, [
        '-hide_banner',
        '-loglevel', 'error',
        '-protocol_whitelist', 'file,rtp,udp',
        '-fflags', '+genpts+discardcorrupt+nobuffer',
        '-flags', 'low_delay',
        '-analyzeduration', '5000000',
        '-probesize', '2000000',
        '-i', this.sdpPath,
        '-an',
        '-vf', scale,
        '-c:v', 'mjpeg',
        '-q:v', '6',
        '-f', 'image2pipe',
        'pipe:1',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });

      const parser = new JpegStreamParser((frame) => this._onFrame(frame));
      this.ffmpeg.stdout.on('data', (chunk) => parser.push(chunk));
      this.ffmpeg.stderr.on('data', (chunk) => {
        this.ffmpegStderr = (this.ffmpegStderr + chunk.toString()).slice(-600);
        if (this.logger.debug) this.logger.debug(`[ffmpeg ${this.cameraId}] ${chunk.toString().trim()}`);
      });
      this.ffmpeg.once('error', (err) => {
        const message = err.code === 'ENOENT'
          ? 'ffmpeg not found. Run npm install to restore the bundled video decoder.'
          : `Video decoder failed: ${err.message}`;
        this._fail(new Error(message));
      });
      this.ffmpeg.once('close', (code) => {
        if (this.stopping || this.failed) return;
        const tail = this.ffmpegStderr.trim().split('\n').pop() || '';
        this._fail(new Error(`Video decoder stopped (exit ${code}${tail ? `: ${tail}` : ''}).`));
      });

      this.fwdSock = dgram.createSocket('udp4');
      this.fwdSock.on('error', (err) => {
        if (this.logger.debug) this.logger.debug(`[udp ${this.cameraId}] ${err.message}`);
      });
    } catch (err) {
      this._fail(new Error(`Video decoder failed: ${err.message}`));
    }
  }

  _waitForSocketOpen(timeoutMs) {
    return new Promise((resolve, reject) => {
      const ws = this.ws;
      if (!ws) {
        reject(new Error('Camera signaling connection failed.'));
        return;
      }
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.off('open', onOpen);
        ws.off('error', onError);
        ws.off('close', onClose);
        if (err) reject(err);
        else resolve();
      };
      const onOpen = () => finish();
      const onError = () => finish(new Error('Camera signaling connection failed.'));
      const onClose = (code) => finish(new Error(`Camera signaling closed (${code}).`));
      const timer = setTimeout(() => finish(new Error('Timed out opening camera signaling.')), timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      ws.once('open', onOpen);
      ws.once('error', onError);
      ws.once('close', onClose);
    });
  }

  _sendSignal(action, payload) {
    sendSignal.call(this, action, payload);
  }

  _onSignal(raw) {
    if (this.failed || this.stopping) return;
    const message = parseSignal(raw);
    if (!message) return;

    if (message.type === 'SDP_ANSWER') {
      if (this.answered) return;
      this.answered = true;
      Promise.resolve(this.pc.setRemoteDescription(message.payload))
        .then(async () => {
          for (const candidate of this.pendingCandidates.splice(0)) {
            try {
              await this.pc.addIceCandidate(candidate);
            } catch (_) {
              // Ignore a stale candidate.
            }
          }
          this.answer.resolve();
        })
        .catch((err) => {
          this._fail(new Error(`Could not start the video session: ${err.message}`));
        });
      return;
    }

    if (message.type === 'ICE_CANDIDATE' && message.payload) {
      if (!this.answered) {
        this.pendingCandidates.push(message.payload);
        return;
      }
      Promise.resolve(this.pc.addIceCandidate(message.payload)).catch(() => {});
    }
  }

  _onFrame(frame) {
    if (this.failed || this.stopping) return;
    this.lastFrame = frame;
    this.lastFrameAt = Date.now();
    if (!this.firstFrameSeen) {
      this.firstFrameSeen = true;
      this.firstFrame.resolve(frame);
    }
    for (const subscriber of this.subscribers) {
      this._writeFrame(subscriber, frame);
    }
  }

  _fail(err) {
    if (this.failed || this.stopping) return;
    this.failed = true;
    this.error = err;
    this.firstFrame.reject(err);
    this.answer.reject(err);
    this.done.reject(err);
    this._endSubscribers();
  }

  _endSubscribers() {
    for (const subscriber of Array.from(this.subscribers)) {
      this._removeSubscriber(subscriber, false);
      if (!subscriber.res.writableEnded) {
        try {
          subscriber.res.end();
        } catch (_) {
          // The connection is already gone.
        }
      }
    }
    this.subscribers.clear();
  }

  _maybeStopIfUnused() {
    if (this.waiters.size === 0 && this.subscribers.size === 0 && !this.stopping && !this.failed) {
      this.stop();
    }
  }

  _removeSubscriber(subscriber, maybeStop = true) {
    if (!this.subscribers.has(subscriber)) return;
    this.subscribers.delete(subscriber);
    if (subscriber.onClose) subscriber.res.off('close', subscriber.onClose);
    if (subscriber.onDrain) subscriber.res.off('drain', subscriber.onDrain);
    subscriber.onDrain = null;
    if (maybeStop) this._maybeStopIfUnused();
  }

  _writeFrame(subscriber, frame) {
    const { res } = subscriber;
    if (subscriber.blocked || res.writableEnded || res.destroyed) return;
    const header = Buffer.from(`--${MJPEG_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`);
    const tail = Buffer.from('\r\n');
    let ok = true;
    try {
      ok = res.write(Buffer.concat([header, frame, tail]));
    } catch (_) {
      this._removeSubscriber(subscriber);
      return;
    }
    if (!ok) {
      subscriber.blocked = true;
      subscriber.onDrain = () => {
        subscriber.blocked = false;
        subscriber.onDrain = null;
        if (this.lastFrame) this._writeFrame(subscriber, this.lastFrame);
      };
      res.once('drain', subscriber.onDrain);
    }
  }

  _addSubscriber(res) {
    const subscriber = { res, blocked: false, onDrain: null, onClose: null };
    subscriber.onClose = () => {
      this._removeSubscriber(subscriber);
      if (!res.writableEnded) {
        try {
          res.end();
        } catch (_) {
          // Already closed.
        }
      }
    };
    this.subscribers.add(subscriber);
    res.once('close', subscriber.onClose);

    try {
      res.statusCode = 200;
      res.setHeader('Content-Type', `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      if (this.lastFrame) this._writeFrame(subscriber, this.lastFrame);
    } catch (err) {
      this._removeSubscriber(subscriber);
      if (!res.writableEnded) {
        try {
          res.end();
        } catch (_) {
          // Already closed.
        }
      }
    }
  }

  /**
   * Wait for the stream to produce a frame, then attach this HTTP response.
   * Rejects if the camera fails before its first frame so the route can send
   * an HTTP error instead of a broken image stream.
   */
  async attach(res) {
    const waiter = { res, onClose: null };
    const removeWaiter = () => {
      if (!this.waiters.has(waiter)) return;
      this.waiters.delete(waiter);
      if (waiter.onClose) res.off('close', waiter.onClose);
      this._maybeStopIfUnused();
    };
    waiter.onClose = () => removeWaiter();
    this.waiters.add(waiter);
    res.once('close', waiter.onClose);

    try {
      await this.firstFrame.promise;
    } catch (err) {
      removeWaiter();
      throw err;
    }

    if (this.stopping || this.failed) {
      removeWaiter();
      throw this.error || new Error('Camera stream stopped.');
    }
    if (res.writableEnded || res.destroyed) {
      removeWaiter();
      return;
    }

    // Add the subscriber before removing the waiter so the stream is never
    // considered unused in between.
    if (!this.ready) this.ready = true;
    this._addSubscriber(res);
    removeWaiter();
  }

  stop() {
    if (this.stopping) return;
    this.stopping = true;
    const err = new Error('Camera stream stopped.');
    this.firstFrame.reject(err);
    this.answer.reject(err);
    this.done.resolve();
    this._endSubscribers();
    this._teardown();
  }

  async _teardown() {
    if (this._cleaned) return;
    this._cleaned = true;

    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch (_) {
        // Ignore.
      }
      this.ws = null;
    }
    if (this.pc) {
      try {
        const closed = this.pc.close();
        if (closed && typeof closed.then === 'function') {
          await Promise.race([closed, delay(2000)]);
        }
      } catch (_) {
        // Ignore.
      }
      this.pc = null;
    }
    if (this.fwdSock) {
      try {
        this.fwdSock.close();
      } catch (_) {
        // Ignore.
      }
      this.fwdSock = null;
    }
    if (this.ffmpeg) {
      try {
        this.ffmpeg.removeAllListeners();
        this.ffmpeg.stdout.removeAllListeners();
        this.ffmpeg.stderr.removeAllListeners();
        this.ffmpeg.kill('SIGKILL');
      } catch (_) {
        // Ignore.
      }
      this.ffmpeg = null;
    }
    if (this.sdpPath) {
      try {
        fs.unlinkSync(this.sdpPath);
      } catch (_) {
        // Ignore.
      }
      this.sdpPath = null;
    }
    this.lastFrame = null;
  }
}

module.exports = { CameraStream, MJPEG_BOUNDARY };
