import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  buildAcpPromptBlocks,
  isAllowedImageSourcePath,
  normalizeAttachmentDescriptors,
  resolveImageAbsolutePath,
  type AcpPromptContentBlock,
  type AcpPromptImageError,
} from '@/shared/image-attachments.js';

/**
 * The ACP prompt content for one CodeBuddy turn, including NON-image files.
 *
 * THE CLAIM. `supportsFiles` was false because only `type:"image"` blocks had a
 * reading. Measured on real CodeBuddy 2.190.0 (2026-12-11, see the task's
 * evidence): a `session/prompt` content block
 *
 *   { "type": "resource",
 *     "resource": { "uri": "file:///…/note.txt", "mimeType": "text/plain",
 *                   "text": "The secret nonce is RESOURCE_NONCE_ABC123.\n" } }
 *
 * reached the model — it replied with `RESOURCE_NONCE_ABC123`, a token present
 * only inside the block. A `resource_link` is delivered too, but the agent then
 * asks the CLIENT for `fs/read_text_file`; the shipped connection has no such
 * handler and answers `-32601`, so the inline `resource.text` form is what makes
 * a file attachment a first-class prompt part with no extra client capability.
 *
 * Inline text is therefore used for a readable file under the size cap; anything
 * else (explicit non-text media type, binary content, oversize) is delivered as
 * a `resource_link`, which the agent can still inspect with its own file tools.
 * An unreadable or out-of-allowlist path FAILS the whole build, exactly as an
 * unreadable image does: an attachment the user made must never be dropped
 * silently.
 */

/** Largest file read into a `resource.text` block; larger files become links. */
export const CODEBUDDY_MAX_INLINE_FILE_BYTES = 1024 * 1024;

/** One ACP `resource` block carrying the file's text inline. */
export type AcpResourceContentBlock = {
  type: 'resource';
  resource: { uri: string; mimeType?: string; text: string };
};

/** One ACP `resource_link` block: the agent reads the path with its own tools. */
export type AcpResourceLinkContentBlock = {
  type: 'resource_link';
  uri: string;
  name: string;
  mimeType?: string;
};

export type CodebuddyPromptContentBlock =
  | AcpPromptContentBlock
  | AcpResourceContentBlock
  | AcpResourceLinkContentBlock;

export type CodebuddyPromptBuildErrorCode =
  | AcpPromptImageError['code']
  | 'FILE_PATH_DENIED'
  | 'FILE_READ_FAILED';

export type CodebuddyPromptBuild =
  | { ok: true; blocks: CodebuddyPromptContentBlock[] }
  | { ok: false; error: { code: CodebuddyPromptBuildErrorCode; message: string; path: string } };

export type CodebuddyPromptBuildOptions = {
  /** Per-image byte ceiling; defaults to the shared ACP image ceiling. */
  maxImageBytes?: number;
  /** Files above this size are delivered as a link; defaults to the constant above. */
  maxInlineFileBytes?: number;
};

const TEXT_MEDIA_TYPE_PREFIX = 'text/';

/** Media types that are plain text but do not use the `text/` prefix. */
const TEXT_APPLICATION_MEDIA_TYPES: readonly string[] = [
  'application/json',
  'application/jsonl',
  'application/xml',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
  'application/javascript',
  'application/typescript',
  'application/sql',
  'application/x-sh',
];

/** Extensions whose content is delivered inline when the descriptor names no media type. */
const TEXT_FILE_EXTENSIONS: readonly string[] = [
  '.txt', '.md', '.markdown', '.json', '.jsonl', '.ndjson', '.yaml', '.yml',
  '.toml', '.csv', '.tsv', '.xml', '.html', '.htm', '.css', '.scss',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.rb', '.go', '.rs',
  '.java', '.kt', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php',
  '.sh', '.bash', '.zsh', '.fish', '.sql', '.log', '.ini', '.cfg', '.conf', '.env',
];

const isTextualDescriptor = (descriptorPath: string, mimeType: string | undefined): boolean => {
  if (mimeType !== undefined) {
    const normalized = mimeType.trim().toLowerCase();
    if (normalized.startsWith(TEXT_MEDIA_TYPE_PREFIX)) {
      return true;
    }
    if (TEXT_APPLICATION_MEDIA_TYPES.includes(normalized)) {
      return true;
    }
    // An explicit non-text media type is authoritative: a PDF is not inline
    // text even when no NUL byte happens to appear in the first chunk.
    return false;
  }
  return TEXT_FILE_EXTENSIONS.includes(path.extname(descriptorPath).toLowerCase());
};

const containsNulByte = (buffer: Buffer): boolean => buffer.includes(0);

/**
 * Builds the `session/prompt` content list: prompt text, image blocks (the
 * measured shared builder), then one block per non-image file attachment.
 *
 * The `options` bag is the driver's own turn options (`images`, `files`), passed
 * whole so the call site does not grow a second argument-access shape.
 */
export async function buildCodebuddyPromptBlocks(
  command: string,
  options: Record<string, unknown>,
  cwd?: string,
  limits: CodebuddyPromptBuildOptions = {},
): Promise<CodebuddyPromptBuild> {
  const imageBuild = await buildAcpPromptBlocks(
    command,
    options.images,
    cwd,
    limits.maxImageBytes !== undefined ? { maxImageBytes: limits.maxImageBytes } : {},
  );
  if (!imageBuild.ok) {
    return imageBuild;
  }

  const blocks: CodebuddyPromptContentBlock[] = [...imageBuild.blocks];
  const descriptors = normalizeAttachmentDescriptors(options.files);
  if (descriptors.length === 0) {
    return { ok: true, blocks };
  }
  // A file-only turn carries no empty `text` block beside its resource blocks.
  if (command === '' && blocks.length > 0 && blocks[0].type === 'text' && blocks[0].text === '') {
    blocks.shift();
  }

  const maxInlineBytes = limits.maxInlineFileBytes ?? CODEBUDDY_MAX_INLINE_FILE_BYTES;
  for (const descriptor of descriptors) {
    const resolvedPath = resolveImageAbsolutePath(cwd, descriptor.path);
    const denied = (): CodebuddyPromptBuild => ({
      ok: false,
      error: {
        code: 'FILE_PATH_DENIED',
        message: `Refusing to read file outside the allowed roots: ${descriptor.path}.`,
        path: descriptor.path,
      },
    });
    if (!isAllowedImageSourcePath(resolvedPath, cwd)) {
      return denied();
    }

    let canonicalPath: string;
    let size: number;
    let isFile: boolean;
    try {
      canonicalPath = await fs.realpath(resolvedPath);
      const stats = await fs.stat(canonicalPath);
      size = stats.size;
      isFile = stats.isFile();
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'FILE_READ_FAILED',
          message: `Could not read attached file ${descriptor.path}: ${(error as Error).message}`,
          path: descriptor.path,
        },
      };
    }
    if (!isAllowedImageSourcePath(canonicalPath, cwd)) {
      return denied();
    }

    const uri = pathToFileURL(canonicalPath).href;
    const name = descriptor.name?.trim() || path.basename(canonicalPath);
    const mimeType = descriptor.mimeType?.trim() || undefined;
    const link: AcpResourceLinkContentBlock = {
      type: 'resource_link',
      uri,
      name,
      ...(mimeType !== undefined ? { mimeType } : {}),
    };

    if (!isFile || size > maxInlineBytes || !isTextualDescriptor(canonicalPath, mimeType)) {
      blocks.push(link);
      continue;
    }

    let buffer: Buffer;
    try {
      buffer = await fs.readFile(canonicalPath);
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'FILE_READ_FAILED',
          message: `Could not read attached file ${descriptor.path}: ${(error as Error).message}`,
          path: descriptor.path,
        },
      };
    }
    if (buffer.length > maxInlineBytes || containsNulByte(buffer)) {
      blocks.push(link);
      continue;
    }

    blocks.push({
      type: 'resource',
      resource: {
        uri,
        ...(mimeType !== undefined ? { mimeType } : {}),
        text: buffer.toString('utf8'),
      },
    });
  }

  return { ok: true, blocks };
}
