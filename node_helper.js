'use strict';

const path = require('node:path');
const NodeHelper = require('node_helper');
const { loadEnvFile } = require(path.join(__dirname, 'src', 'config'));
const { createEmbedServer } = require(path.join(__dirname, 'src', 'embed-server'));

module.exports = NodeHelper.create({
  start() {
    loadEnvFile();
    this.embedServer = createEmbedServer();
  },

  socketNotificationReceived(notification, payload) {
    if (notification !== 'WYZE_START') return;

    const data = payload && typeof payload === 'object' ? payload : {};
    if (!this.embedServer.addFrameAncestor(data.parentOrigin)) {
      this.sendSocketNotification('WYZE_SERVER_ERROR', {
        message: 'WyzeWatcher got an invalid MagicMirror address. Reload MagicMirror and try again.',
      });
      return;
    }

    return this.embedServer
      .start({ port: data.port, host: data.host })
      .then((server) => {
        this.sendSocketNotification('WYZE_SERVER_READY', server);
      })
      .catch((err) => {
        const message = err && err.message ? err.message : 'WyzeWatcher could not start.';
        console.error(`${this.name || 'MMM-WyzeWatcher'}: ${message}`);
        this.sendSocketNotification('WYZE_SERVER_ERROR', { message });
      });
  },

  stop() {
    return this.embedServer ? this.embedServer.stop() : Promise.resolve();
  },
});
