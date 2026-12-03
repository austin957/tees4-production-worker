import { randomUUID } from 'node:crypto';
import type { MockupifyPost } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';

export const mockupifyDesignTextMaxLength = 255;

export function isMockupifyDesignText(value: unknown): value is string {
  return typeof value === 'string' && value.isWellFormed() && value.length <= mockupifyDesignTextMaxLength && !value.includes('\u0000');
}

export function encodeMockupifyDesignMultipart(request: Extract<MockupifyPost, { operation: 'upload_design' }>, bytes: Buffer) {
  // FormData serialization normalizes line endings in fields. Write the approved strings verbatim.
  const boundary = `tees4-${randomUUID()}`;
  const fields = Object.entries(request.fields);
  if (fields.some(([, value]) => String(value).includes(boundary)) || bytes.includes(boundary)) {
    throw new WorkerError('MOCKUPIFY_MULTIPART_BOUNDARY', 'Could not encode the reviewed PNG and exact design fields.');
  }
  const parts = fields.map(([key, value]) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`);
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: new Blob([
      ...parts,
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${request.file.name}"\r\n` +
        `Content-Type: ${request.file.type}\r\n\r\n`,
      new Uint8Array(bytes),
      `\r\n--${boundary}--\r\n`,
    ]),
  };
}
