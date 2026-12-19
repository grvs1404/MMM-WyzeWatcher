/* Sample camera feeds for demo mode. These are drawn on a canvas and are not
   connected to Wyze or to any real camera. */
(function () {
  'use strict';

  var SCENES = {
    'front-door': { src: '/demo/front-door.jpg', light: [0.26, 0.22, 0.38], color: [255, 186, 108] },
    'driveway': { src: '/demo/driveway.jpg', light: [0.62, 0.17, 0.42], color: [255, 184, 104] },
    'backyard': { src: '/demo/backyard.jpg', light: [0.68, 0.63, 0.4], color: [255, 206, 140] },
    'garage': { src: '/demo/garage.jpg', light: [0.47, 0.13, 0.4], color: [222, 236, 255] },
    'side-gate': { src: '/demo/side-gate.jpg', light: [0.18, 0.13, 0.4], color: [255, 194, 122] }
  };

  var reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function makeNoiseTile(seed) {
    var canvas = document.createElement('canvas');
    var width = 128;
    var height = 72;
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');
    var image = ctx.createImageData(width, height);
    var state = ((seed * 9301) + 49297) % 233280;
    for (var i = 0; i < image.data.length; i += 4) {
      state = (state * 9301 + 49297) % 233280;
      var value = Math.floor((state / 233280) * 255);
      image.data[i] = value;
      image.data[i + 1] = value;
      image.data[i + 2] = value;
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  function DemoFeed(canvas, sceneName, index) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.scene = SCENES[sceneName] || null;
    this.phase = (index || 0) * 1.73 + 0.4;
    this.running = true;
    this.ready = false;
    this.lastDraw = 0;
    this.failed = false;
    this.noiseTiles = [makeNoiseTile((index || 0) + 3), makeNoiseTile((index || 0) + 17)];
    this.img = new Image();
    this.img.decoding = 'async';
    this._loop = this._loop.bind(this);
    this._onVisibility = this._onVisibility.bind(this);

    var self = this;
    this.img.onload = function () {
      self.ready = true;
      self.resize();
    };
    this.img.onerror = function () {
      self.failed = true;
      self.ready = false;
      self.draw(0, true);
    };

    document.addEventListener('visibilitychange', this._onVisibility);
    this.resizeObserver = new ResizeObserver(function () {
      self.resize();
    });
    this.resizeObserver.observe(canvas);
    this.resize();
    this._raf = requestAnimationFrame(this._loop);

    if (this.scene) this.img.src = this.scene.src;
  }

  DemoFeed.prototype._onVisibility = function () {
    if (!document.hidden) this.lastDraw = 0;
  };

  DemoFeed.prototype._loop = function (timestamp) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._loop);
    if (document.hidden) return;
    var interval = reduceMotion.matches ? 1000 : 100;
    if (timestamp - this.lastDraw < interval) return;
    this.lastDraw = timestamp;
    this.draw(timestamp / 1000, false);
  };

  DemoFeed.prototype.resize = function () {
    var rect = this.canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    var width = Math.max(320, Math.min(1280, Math.round(rect.width * dpr)));
    var height = Math.max(180, Math.min(1280, Math.round(rect.height * dpr)));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
      this.lastDraw = 0;
    }
    this.draw(performance.now() / 1000, true);
  };

  DemoFeed.prototype.draw = function (time, force) {
    if (!this.running || !this.ctx) return;
    var ctx = this.ctx;
    var width = this.canvas.width;
    var height = this.canvas.height;
    var img = this.img;

    if (!this.ready || !img.naturalWidth || this.failed) {
      var placeholder = ctx.createLinearGradient(0, 0, width, height);
      placeholder.addColorStop(0, '#14232b');
      placeholder.addColorStop(1, '#070a0d');
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = placeholder;
      ctx.fillRect(0, 0, width, height);
      return;
    }

    var motion = reduceMotion.matches ? 0 : 1;
    var t = reduceMotion.matches ? this.phase : time;
    var zoom = 1.045 + Math.sin(t * 0.075 + this.phase) * 0.016 * motion;
    var panX = Math.sin(t * 0.05 + this.phase * 0.8) * 0.012 * motion;
    var panY = Math.cos(t * 0.043 + this.phase) * 0.008 * motion;
    var scale = Math.max(width / img.naturalWidth, height / img.naturalHeight) * zoom;
    var drawWidth = img.naturalWidth * scale;
    var drawHeight = img.naturalHeight * scale;
    var dx = (width - drawWidth) / 2 + panX * width;
    var dy = (height - drawHeight) / 2 + panY * height;

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.drawImage(img, dx, dy, drawWidth, drawHeight);

    // A slow, gentle change in the warm light makes each scene feel alive.
    if (this.scene && this.scene.light) {
      var lx = this.scene.light[0];
      var ly = this.scene.light[1];
      var lr = this.scene.light[2];
      var c = this.scene.color;
      var strength = 0.09
        + 0.05 * Math.sin(t * 2.2 + this.phase)
        + 0.024 * Math.sin(t * 7.7 + this.phase * 2.1) * motion;
      strength = Math.max(0, strength);
      var cx = dx + drawWidth * lx;
      var cy = dy + drawHeight * ly;
      var radius = Math.max(width, height) * lr;
      var glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      glow.addColorStop(0, 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + strength.toFixed(3) + ')');
      glow.addColorStop(0.45, 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (strength * 0.34).toFixed(3) + ')');
      glow.addColorStop(1, 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',0)');
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);
    }

    // Soft lens vignette.
    ctx.globalCompositeOperation = 'source-over';
    var vignette = ctx.createRadialGradient(
      width * 0.5, height * 0.46, Math.min(width, height) * 0.24,
      width * 0.5, height * 0.5, Math.max(width, height) * 0.76
    );
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(0.64, 'rgba(0,0,0,0.12)');
    vignette.addColorStop(1, 'rgba(0,0,0,0.62)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);

    // Low-light sensor grain.
    var grainRate = reduceMotion.matches ? 1 : 8;
    var tile = this.noiseTiles[Math.floor(t * grainRate + this.phase) % this.noiseTiles.length];
    var offsetX = Math.floor((Math.sin(t * 13.1 + this.phase) * 0.5 + 0.5) * width * 0.35);
    var offsetY = Math.floor((Math.cos(t * 11.7 + this.phase) * 0.5 + 0.5) * height * 0.35);
    ctx.save();
    ctx.globalAlpha = 0.075;
    ctx.globalCompositeOperation = 'overlay';
    for (var x = -offsetX; x < width; x += tile.width) {
      for (var y = -offsetY; y < height; y += tile.height) {
        ctx.drawImage(tile, x, y);
      }
    }
    ctx.restore();
  };

  DemoFeed.prototype.destroy = function () {
    this.running = false;
    cancelAnimationFrame(this._raf);
    if (this.resizeObserver) this.resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.img.onload = null;
    this.img.onerror = null;
    this.ctx = null;
  };

  window.WyzeDemoFeed = {
    create: function (canvas, sceneName, index) {
      return new DemoFeed(canvas, sceneName, index);
    },
    scenes: Object.keys(SCENES)
  };
})();
