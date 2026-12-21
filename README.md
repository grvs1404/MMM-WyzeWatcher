# WyzeWatcher

A full-screen magic mirror for Wyze cameras. Sign in with your Wyze web credentials, pick up to four cameras, and keep their live feeds side by side with a quiet clock and date.

It runs two ways with the same mirror UI:

- **Standalone:** run a small server and open the mirror in a full-screen browser.
- **Inside MagicMirror²:** add the `MMM-WyzeWatcher` module. Its node helper starts the same server and shows the same UI in one full-screen frame.

![WyzeWatcher mirror in demo mode](docs/mirror-preview.jpg)

> The screenshot above is **demo mode**. Demo cameras are sample scenes drawn in the browser. They are not live Wyze feeds.

## What it does

- Signs in to Wyze with your email, password, and a free developer API key.
- Lists the cameras on your account and lets you choose **up to four**.
- Opens one live WebRTC stream per selected camera and shows all selected feeds at the same time.
- Keeps credentials on the server. The browser only gets a random session cookie.
- Lets you click a feed to focus it, then press `Esc` to return to the grid.
- Includes a clearly labeled demo mode so you can try the mirror without an account.

## Requirements

- Node.js 20.12 or newer
- A Wyze account with at least one camera that supports WebRTC live streaming
- A Wyze developer API key (free)
- MagicMirror² (tested with version 2.38.0) for the module mode

## Run standalone

```bash
npm install
npm start
```

Open <http://localhost:3000>.

On first load you can either:

1. Sign in with your Wyze email, password, **API ID**, and **API key**, or
2. Select **Explore the demo** to preview the mirror with sample scenes.

### Get a Wyze API key

Wyze requires a developer API key for third-party sign-in. The key also acts as the second factor, so sign-in works without a separate 2FA prompt.

1. Open the [Wyze Developer Console](https://developer-api-console.wyze.com/#/apikey/view).
2. Sign in with the same account you use in the Wyze app.
3. Select **Create API key**.
4. Copy the **Key ID** and **API Key** into the sign-in form.

Only one API key can exist per Wyze account at a time.

## Run inside MagicMirror²

The wrapper does not copy the mirror UI. The node helper starts the same Express app that standalone mode uses, and the MagicMirror² module shows that page in one full-screen frame.

1. Clone this repository into the `modules` folder of MagicMirror²:

```bash
cd ~/MagicMirror/modules
git clone https://github.com/grvs1404/MMM-WyzeWatcher.git MMM-WyzeWatcher
cd MMM-WyzeWatcher
npm install
```

2. Add this block to the `modules` array in `~/MagicMirror/config/config.js`:

```js
{
  module: "MMM-WyzeWatcher",
  position: "fullscreen_below",
  config: {
    port: 3010,
    host: "127.0.0.1"
  }
}
```

3. Restart MagicMirror². Sign in inside the mirror, or use `.env` for automatic sign-in.

`position: "fullscreen_below"` puts WyzeWatcher across the whole screen behind other MagicMirror² modules. WyzeWatcher has its own clock and camera controls inside the frame. Hide or remove your other modules if you want only WyzeWatcher on the glass. Use `fullscreen_above` only if WyzeWatcher must cover all other modules.

| Option | Default | Purpose |
| --- | --- | --- |
| `port` | `3010` | Local HTTP port for the embedded app. Change it if another program uses this port. |
| `host` | `127.0.0.1` | Network address for the embedded app. Keep this value when the browser runs on the MagicMirror device. To open MagicMirror from another device, set it to `0.0.0.0`. |

The `.env` file in the module folder is still read for automatic sign-in and stream settings. `PORT` and `HOST` in `.env` apply to the standalone server only. The wrapper uses the module options above.

When MagicMirror² opens, the wrapper tells its node helper the address of the MagicMirror² page. The app allows that address to frame it. A standalone page still refuses to be framed by other sites.

## Configuration

Copy `.env.example` to `.env` to change the defaults. The standalone server reads `.env` at startup. The MagicMirror² node helper reads `.env` from the module folder.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the standalone mirror. The MagicMirror² wrapper uses its `port` option instead. |
| `HOST` | `0.0.0.0` | Address the standalone server listens on. The MagicMirror² wrapper uses its `host` option instead. |
| `WYZE_EMAIL` | empty | Email for automatic sign-in. |
| `WYZE_PASSWORD` | empty | Password for automatic sign-in. |
| `WYZE_KEY_ID` | empty | API ID for automatic sign-in. |
| `WYZE_API_KEY` | empty | API key for automatic sign-in. |
| `WYZE_SUBSTREAM` | `true` | Use the lower-bandwidth camera substream. Recommended for four feeds. |
| `WYZE_RELAY` | `auto` | `auto` allows a TURN relay when the camera is not on this server's network. `never` uses direct/STUN connections only. |
| `STREAM_FPS` | `4` | Frames per second sent to the mirror for each camera. Range: 1–10. |

### Automatic sign-in for a kiosk

If all four of `WYZE_EMAIL`, `WYZE_PASSWORD`, `WYZE_KEY_ID`, and `WYZE_API_KEY` are set, the mirror signs in automatically and selects the first four online cameras. The sign-out button is hidden in this mode. Remove the variables from `.env` to return to the sign-in screen. This works in both standalone and MagicMirror² mode.

## How it works

1. The Express server signs in through the unofficial [`wyze-node`](https://github.com/noelportugal/wyze-node) library and keeps the Wyze tokens on the server.
2. For each selected camera, the server opens a WebRTC session with Wyze's camera signaling service.
3. Incoming H.264 video is sent to a local FFmpeg process, which turns it into JPEG frames.
4. The server shares one upstream stream per camera and sends the frames to the browser as an MJPEG stream (`multipart/x-mixed-replace`).
5. The browser shows up to four of those streams in a grid. Removing a camera or signing out stops its upstream stream.
6. In MagicMirror² mode, `node_helper.js` starts the same Express app on a local port. The module shows it in one iframe. The node helper stops the server when MagicMirror² stops.

The server enforces the four-camera limit. The camera picker also disables extra choices and explains how to swap a camera.

## Credentials and privacy

- Your Wyze password is sent only to this server and is held in server memory for the signed-in session. It is not saved in browser storage or cookies.
- The browser receives an `HttpOnly`, `SameSite=Lax` session cookie. The cookie is marked `Secure` when the app is served over HTTPS.
- `wyze-node` caches Wyze access and refresh tokens in `./scratch/`. That folder is ignored by git. Delete it to remove cached tokens. In MagicMirror² mode, this folder is under the MagicMirror² start folder.
- Camera IDs sent to the browser are random per sign-in. MAC addresses and Wyze tokens stay on the server.
- The MagicMirror² wrapper starts the embedded app on `127.0.0.1` by default. Only the browser on the MagicMirror device can reach it.
- If you set the module `host` option to `0.0.0.0`, other devices on your network can open the WyzeWatcher page on that port. With automatic sign-in on, they can also see the selected cameras. Use a trusted network.
- This app has no built-in user login for the mirror page beyond the Wyze session. Run it on a trusted local network. If you expose it to the internet, put it behind HTTPS and an access proxy.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| Wyze rejects the sign-in | Check the email, password, API ID, and API key. Use the API ID and API key from the same Wyze account. If you sign in to Wyze with Google or Apple, set a Wyze password in the Wyze app first. Create a fresh API key if the old one expired or was deleted. |
| A camera shows **Retrying** | Make sure the camera is online in the Wyze app. Check that the server's network allows outbound UDP. A VPN, firewall, or cloud server can block UDP and stop the camera video. Run the mirror on your home network if you can. Try `WYZE_SUBSTREAM=false`, or keep `WYZE_RELAY=auto` so a TURN relay can be used. |
| Feeds are slow or the mirror is hot | Lower `STREAM_FPS` (for example to `2`). Four simultaneous streams use four FFmpeg processes. |
| `ffmpeg not found` | Run `npm rebuild ffmpeg-static`, or install FFmpeg on `PATH`. |
| The camera list is empty | Add the camera in the Wyze app, then use **Refresh list** in the camera picker. |
| MagicMirror² shows **Port 3010 is already in use** | Set another `port` value in the module config, then restart MagicMirror². Another app or a standalone WyzeWatcher may already use that port. |
| MagicMirror² is loaded from another device and the frame stays blank | Set `"host": "0.0.0.0"` in the module config, then reload. Keep the default `127.0.0.1` when the browser runs on the MagicMirror device. |
| MagicMirror² says the module is missing | Make sure the folder is named `MMM-WyzeWatcher`, the file `MMM-WyzeWatcher.js` is in that folder, and `npm install` ran there. Restart MagicMirror². |

## Development

```bash
npm run dev   # restart the server when files change
npm test      # parser, API, and MagicMirror² wrapper tests
```

Project layout:

```text
server.js               Standalone HTTP server entry point
MMM-WyzeWatcher.js      MagicMirror² browser module (one full-screen frame)
MMM-WyzeWatcher.css     Styles for the MagicMirror² frame and status messages
node_helper.js          MagicMirror² helper; starts the shared app
src/app.js              Express routes, sessions, cookies, camera selection
src/embed-server.js     Embedded server lifecycle and allowed frame origins
src/wyze-account.js     Wyze sign-in and camera lookup
src/camera-stream.js    WebRTC session, FFmpeg decoder, MJPEG fan-out
src/stream-hub.js       One shared stream per session and camera
src/mjpeg.js            JPEG frame splitter
src/demo-account.js     Sample cameras for demo mode
public/                 Mirror interface, styles, demo scenes, fonts
test/                   Node test runner tests
```

## Notes

- This is an unofficial project and is not affiliated with Wyze Labs.
- Wyze can change its private API at any time. A Wyze app or service change may break sign-in or streaming.
- Some Wyze camera models or firmware versions may not support WebRTC streaming through this flow.
- The demo scenes are sample images with light animation. They do not contact Wyze or any real camera.
