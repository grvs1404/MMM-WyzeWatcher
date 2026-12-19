'use strict';

const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

/**
 * Splits a byte stream of back-to-back JPEG images into complete frames.
 * FFmpeg's image2pipe muxer writes plain JPEGs with no length prefix, so the
 * SOI (FF D8) and EOI (FF D9) markers delimit each frame.
 */
class JpegStreamParser {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.buffer = Buffer.alloc(0);
    this.droppedBytes = 0;
  }

  push(chunk) {
    if (!chunk || chunk.length === 0) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);

    while (this.buffer.length >= 2) {
      const start = this.buffer.indexOf(SOI);
      if (start === -1) {
        // Keep a trailing 0xFF: the next chunk may start with 0xD8.
        const keep = this.buffer[this.buffer.length - 1] === 0xff ? 1 : 0;
        this.droppedBytes += this.buffer.length - keep;
        this.buffer = keep ? this.buffer.subarray(this.buffer.length - 1) : Buffer.alloc(0);
        return;
      }
      if (start > 0) {
        this.droppedBytes += start;
        this.buffer = this.buffer.subarray(start);
      }

      const end = this.buffer.indexOf(EOI, 2);
      if (end === -1) {
        if (this.buffer.length > MAX_BUFFER_BYTES) {
          this.droppedBytes += this.buffer.length;
          this.buffer = Buffer.alloc(0);
        }
        return;
      }

      const frame = Buffer.from(this.buffer.subarray(0, end + 2));
      this.buffer = this.buffer.subarray(end + 2);
      this.onFrame(frame);
    }
  }
}

module.exports = { JpegStreamParser };
