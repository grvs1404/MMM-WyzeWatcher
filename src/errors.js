'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.expose = true;
  }
}

function describeLoginError(err) {
  const raw = String((err && err.message) || err || '');
  const status = err && err.response && err.response.status;
  const code = err && err.code;

  if (/developer API key/i.test(raw)) {
    return 'Wyze needs a developer API key for this sign-in. Create a free key in the Wyze Developer Console and paste its Key ID and API Key here.';
  }
  if (/2FA|two-factor|mfa/i.test(raw)) {
    return 'Wyze asked for two-factor sign-in. Create a new developer API key in the Wyze Developer Console and try again.';
  }
  if (code === 'ENOTFOUND' || code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'EAI_AGAIN' || code === 'ECONNRESET') {
    return 'Could not reach Wyze. Check this server\'s internet connection and try again.';
  }
  if (status === 400 || status === 401 || status === 403) {
    return 'Wyze did not accept those credentials. Check your email, password, API ID, and API key.';
  }
  if (/login failed|invalid|incorrect|password|email|credential/i.test(raw)) {
    return 'Wyze did not accept those credentials. Check your email, password, API ID, and API key.';
  }
  if (/timeout/i.test(raw)) {
    return 'Wyze took too long to answer. Try again in a moment.';
  }
  return 'Could not sign in to Wyze. Check your credentials and try again.';
}

function describeStreamError(err) {
  const raw = String((err && err.message) || err || '');
  if (/ffmpeg not found|Video decoder/i.test(raw)) {
    return 'The video decoder is not available on this server. Run npm install again.';
  }
  if (/timed out|timeout/i.test(raw)) {
    return 'The camera took too long to answer.';
  }
  if (/signaling URL|is it online|offline/i.test(raw)) {
    return 'The camera is offline or did not return a video stream.';
  }
  if (/signaling|WebRTC|video session|stream stopped/i.test(raw)) {
    return 'Could not open the camera stream.';
  }
  return 'The camera stream is not available right now.';
}

module.exports = { HttpError, describeLoginError, describeStreamError };
