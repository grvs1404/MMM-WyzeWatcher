/* MagicMirror² wrapper for the WyzeWatcher mirror. */

Module.register("MMM-WyzeWatcher", {
  defaults: {
    port: 3010,
    host: "127.0.0.1",
  },

  start() {
    this.server = null;
    this.error = null;
    this.sendSocketNotification("WYZE_START", {
      port: this.config.port,
      host: this.config.host,
      parentOrigin: window.location.origin,
    });
  },

  getHeader() {
    return null;
  },

  getStyles() {
    return ["MMM-WyzeWatcher.css"];
  },

  isLoopback(host) {
    return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host);
  },

  browserHost() {
    const hostname = window.location.hostname || "127.0.0.1";
    return hostname === "::1" || hostname === "[::1]" ? "127.0.0.1" : hostname;
  },

  loopbackHint() {
    if (!this.server) return null;
    if (!this.isLoopback(this.server.host) || this.isLoopback(this.browserHost())) return null;
    return (
      "WyzeWatcher is bound to " + this.server.host + " on the MagicMirror device. " +
      "To open MagicMirror from another device, set \"host\": \"0.0.0.0\" in the module config and reload."
    );
  },

  buildMessage(text, isError) {
    const box = document.createElement("div");
    box.className = "wyzewatcher-message" + (isError ? " is-error" : "");
    if (!isError) {
      const spinner = document.createElement("span");
      spinner.className = "wyzewatcher-spinner";
      spinner.setAttribute("aria-hidden", "true");
      box.appendChild(spinner);
    }
    const line = document.createElement("p");
    line.textContent = text;
    box.appendChild(line);
    return box;
  },

  getDom() {
    const wrapper = document.createElement("div");
    wrapper.className = "wyzewatcher-embed";

    if (this.error) {
      wrapper.appendChild(this.buildMessage(this.error, true));
      return wrapper;
    }

    const hint = this.loopbackHint();
    if (hint) {
      wrapper.appendChild(this.buildMessage(hint, true));
      return wrapper;
    }

    if (!this.server) {
      wrapper.appendChild(this.buildMessage("Starting WyzeWatcher\u2026", false));
      return wrapper;
    }

    const frame = document.createElement("iframe");
    frame.className = "wyzewatcher-frame";
    frame.src = "http://" + this.browserHost() + ":" + this.server.port + "/";
    frame.title = "WyzeWatcher camera mirror";
    wrapper.appendChild(frame);
    return wrapper;
  },

  socketNotificationReceived(notification, payload) {
    if (notification === "WYZE_SERVER_READY") {
      this.server = { port: payload.port, host: payload.host };
      this.error = null;
      this.updateDom(0);
    } else if (notification === "WYZE_SERVER_ERROR") {
      this.server = null;
      this.error = payload && payload.message ? payload.message : "WyzeWatcher could not start.";
      this.updateDom(0);
    }
  },
});
