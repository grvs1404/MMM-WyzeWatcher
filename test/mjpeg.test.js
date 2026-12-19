'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JpegStreamParser } = require('../src/mjpeg');

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

function jpeg(...bytes) {
  return Buffer.concat([SOI, Buffer.from(bytes), EOI]);
}

test('JpegStreamParser splits frames across arbitrary chunks', () => {
  const frames = [];
  const parser = new JpegStreamParser((frame) => frames.push(frame));
  const first = jpeg(0x01, 0x02, 0x03);
  const second = jpeg(0x04, 0x05);
  const stream = Buffer.concat([first, second]);

  // Feed one byte at a time, including the SOI and EOI markers.
  for (const byte of stream) parser.push(Buffer.from([byte]));

  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], first);
  assert.deepEqual(frames[1], second);
});

test('JpegStreamParser handles several frames in one chunk and leading noise', () => {
  const frames = [];
  const parser = new JpegStreamParser((frame) => frames.push(frame));
  const first = jpeg(0x10, 0x20);
  const second = jpeg(0x30, 0x40, 0x50);
  const stream = Buffer.concat([Buffer.from([0x00, 0x11, 0xff]), first, second]);

  parser.push(stream);

  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], first);
  assert.deepEqual(frames[1], second);
  assert.equal(parser.droppedBytes, 3);
});

test('JpegStreamParser keeps a trailing 0xFF for the next chunk', () => {
  const frames = [];
  const parser = new JpegStreamParser((frame) => frames.push(frame));
  const frame = jpeg(0x7f);

  parser.push(Buffer.concat([Buffer.from([0x00, 0x00]), Buffer.from([0xff])]));
  parser.push(Buffer.concat([Buffer.from([0xd8]), frame.subarray(2)]));

  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], frame);
});
