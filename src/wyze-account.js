'use strict';

const crypto = require('node:crypto');
const Wyze = require('wyze-node');

/**
 * One signed-in Wyze account. Camera IDs are random per sign-in, so the
 * browser never handles MAC addresses or account tokens.
 */
class WyzeAccount {
  constructor(credentials, options = {}) {
    this.username = String(credentials.email || '').trim();
    this.password = String(credentials.password || '');
    this.keyId = String(credentials.keyId || '').trim();
    this.apiKey = String(credentials.apiKey || '').trim();
    this.substream = options.substream !== false;
    this.salt = crypto.randomBytes(12).toString('hex');
    this.client = null;
    this.cameras = new Map();
    this.kind = 'wyze';
  }

  async connect() {
    this.client = new Wyze({
      username: this.username,
      password: this.password,
      keyId: this.keyId,
      apiKey: this.apiKey,
    });
    await this.refreshCameras();
    return this.listCameras();
  }

  idForMac(mac) {
    return crypto.createHash('sha256').update(`${this.salt}:${mac}`).digest('hex').slice(0, 16);
  }

  async refreshCameras() {
    const devices = await this.client.getCameras();
    const next = new Map();
    for (const device of Array.isArray(devices) ? devices : []) {
      if (!device || !device.mac) continue;
      const id = this.idForMac(device.mac);
      next.set(id, {
        id,
        mac: device.mac,
        device,
        name: String(device.nickname || 'Wyze camera').trim() || 'Wyze camera',
        model: String(device.product_model || '').trim(),
        online: Number(device.conn_state) === 1,
      });
    }
    this.cameras = next;
    return this.listCameras();
  }

  listCameras() {
    return Array.from(this.cameras.values(), (camera) => ({
      id: camera.id,
      name: camera.name,
      model: camera.model,
      online: camera.online,
    }));
  }

  getCamera(cameraId) {
    return this.cameras.get(cameraId) || null;
  }

  async getSignalingInfo(cameraId) {
    const camera = this.cameras.get(cameraId);
    if (!camera) throw new Error('Camera is not on this account.');

    let info = await this.client.getCameraSignalingInfo(camera.device, { substream: this.substream });
    if (!info || !info.signalingUrl) {
      // getObjectList refreshes an expired access token; retry once with it.
      await this.client.getObjectList();
      info = await this.client.getCameraSignalingInfo(camera.device, { substream: this.substream });
    }
    if (!info || !info.signalingUrl) {
      throw new Error('Camera is offline or did not return a signaling URL.');
    }
    return info;
  }
}

module.exports = { WyzeAccount };
