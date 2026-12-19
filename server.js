'use strict';

const { loadEnvFile, getConfig } = require('./src/config');
const { createApp } = require('./src/app');

loadEnvFile();

const config = getConfig();
const app = createApp({ config });
const context = app.locals.context;

const server = app.listen(config.port, config.host, () => {
  console.log(`WyzeWatcher mirror is running at http://localhost:${config.port}`);
  if (config.envCredentials) {
    console.log('Server credentials found: automatic sign-in is enabled.');
  } else {
    console.log('Open the mirror to sign in with your Wyze web credentials, or try demo mode.');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${config.port} is already in use. Set PORT to a free port and try again.`);
  } else {
    console.error('Server error:', err);
  }
  process.exit(1);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  context.close();
  server.close(() => process.exit(0));
  const timer = setTimeout(() => process.exit(0), 3000);
  if (typeof timer.unref === 'function') timer.unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
