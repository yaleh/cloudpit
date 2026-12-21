/**
 * The upload reader must name the server's refusal.
 *
 * The shared-instance REST gate answers `{ error: { code, message } }` for a
 * refusal; the reader used to interpolate that object, which is the literal
 * `Failed to upload files: [object Object]` the composer reported on
 * 2026-12-21. These arms pin the structured message, the legacy string envelope
 * and the status fallback for a body that carries neither.
 *
 * Falsifiable: restore `body?.error` as the thrown message and the first arm
 * reads `[object Object]`.
 *
 * Run: npx vitest run src/modules/chat-composer/tests/attachmentUploadError.test.ts
 */
import assert from 'node:assert/strict';

import { describe, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ uploadFiles: vi.fn() }));

vi.mock('@/shared/api', () => ({ api: { assets: { uploadFiles: mocks.uploadFiles } } }));

import { uploadAttachmentFiles } from '@/modules/chat-composer/hooks/attachments/useAttachmentState';

const attachedFile = () => new File(['x'], 'a.png', { type: 'image/png' });

const rejectsWithMessage = (promise: Promise<unknown>, message: string) =>
  assert.rejects(promise, (error: unknown) => (error as Error).message === message);

describe('uploadAttachmentFiles', () => {
  it('reads the structured shared-instance message instead of [object Object]', async () => {
    mocks.uploadFiles.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: async () => ({
        success: false,
        error: { code: 'SHARED_INSTANCE_ROUTE_UNCLASSIFIED', message: 'Forbidden' },
      }),
    });
    await rejectsWithMessage(uploadAttachmentFiles([attachedFile()]), 'Forbidden');
  });

  it('keeps the legacy string envelope', async () => {
    mocks.uploadFiles.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: 'Invalid file type' }),
    });
    await rejectsWithMessage(uploadAttachmentFiles([attachedFile()]), 'Invalid file type');
  });

  it('falls back to the HTTP status when the body is unreadable', async () => {
    mocks.uploadFiles.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('not json');
      },
    });
    await rejectsWithMessage(uploadAttachmentFiles([attachedFile()]), 'Upload failed (HTTP 500)');
  });
});
