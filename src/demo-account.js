'use strict';

const DEMO_CAMERAS = [
  { id: 'demo-front-door', name: 'Front Door', model: 'Wyze Cam v4', online: true, scene: 'front-door' },
  { id: 'demo-driveway', name: 'Driveway', model: 'Wyze Cam Pan v3', online: true, scene: 'driveway' },
  { id: 'demo-backyard', name: 'Backyard', model: 'Wyze Cam OG', online: true, scene: 'backyard' },
  { id: 'demo-garage', name: 'Garage', model: 'Wyze Cam v3', online: true, scene: 'garage' },
  { id: 'demo-side-gate', name: 'Side Gate', model: 'Wyze Cam v3', online: true, scene: 'side-gate' },
  { id: 'demo-patio', name: 'Patio', model: 'Wyze Battery Cam Pro', online: false, scene: null },
];

/**
 * Sample cameras for the demo preview. The pictures are drawn in the browser;
 * no Wyze account or camera is contacted in this mode.
 */
class DemoAccount {
  constructor() {
    this.kind = 'demo';
    this.username = 'demo@preview.local';
    this.cameras = new Map(DEMO_CAMERAS.map((camera) => [camera.id, { ...camera }]));
  }

  async connect() {
    return this.listCameras();
  }

  async refreshCameras() {
    return this.listCameras();
  }

  listCameras() {
    return Array.from(this.cameras.values(), (camera) => ({
      id: camera.id,
      name: camera.name,
      model: camera.model,
      online: camera.online,
      scene: camera.scene,
    }));
  }

  getCamera(cameraId) {
    return this.cameras.get(cameraId) || null;
  }

  async getSignalingInfo() {
    throw new Error('Demo cameras do not open a live stream.');
  }
}

module.exports = { DemoAccount, DEMO_CAMERAS };
