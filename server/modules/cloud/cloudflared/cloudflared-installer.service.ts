/**
 * SHA-256-pinned cloudflared installer (gap-cloudflared-installer).
 *
 * The resolver (`cloudflared-binary.service.ts`) reads and verifies the binary
 * that is already on disk; this module is the other half: a non-interactive
 * download → verify → atomic install. It reuses the resolver's pin table and
 * default root, so the installer can never write bytes the resolver then
 * refuses, and an operator never picks a version/architecture the runtime does
 * not support.
 *
 * Contract:
 *   - the pin comes from `CLOUDFLARED_BINARY_PINS` (never from an argument);
 *   - the release asset is SHA-256 verified BEFORE anything is written;
 *   - the binary lands atomically at `<rootDir>/<version>/<executableName>`
 *     with mode `0755` (temp file in the same directory + `rename`);
 *   - an existing verified binary is a no-op success;
 *   - an existing mismatching binary is refused, not silently replaced
 *     (`force` re-downloads and replaces it after the same verification).
 *
 * No tunnel token or instance secret is read, logged or persisted here: the
 * only inputs are public release identifiers.
 */
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import {
  CLOUDFLARED_BINARY_PINS,
  CLOUDFLARED_PINNED_VERSION,
  defaultCloudflaredBinaryRoot,
  type CloudflaredArch,
  type CloudflaredBinaryPin,
  type CloudflaredPlatform,
} from './cloudflared-binary.service.js';

/** Official release download root; the version and asset name are appended. */
export const CLOUDFLARED_RELEASE_BASE_URL =
  'https://github.com/cloudflare/cloudflared/releases/download';

export type CloudflaredInstallErrorCode =
  | 'unsupported-platform'
  | 'asset-missing'
  | 'download-failed'
  | 'checksum-mismatch'
  | 'existing-binary-corrupt'
  | 'install-failed';

export class CloudflaredInstallError extends Error {
  readonly code: CloudflaredInstallErrorCode;

  constructor(code: CloudflaredInstallErrorCode, message: string) {
    super(message);
    this.name = 'CloudflaredInstallError';
    this.code = code;
  }
}

export type InstallCloudflaredOptions = {
  platform?: string;
  arch?: string;
  version?: string;
  /** Install root; defaults to the resolver's `defaultCloudflaredBinaryRoot()`. */
  rootDir?: string;
  /** Test seam: a deterministic pin table can replace the shipped one. */
  pins?: readonly CloudflaredBinaryPin[];
  /** Replace an existing mismatching binary after re-verifying the download. */
  force?: boolean;
  /** Test seam: the release host (a local fake server in the criteria). */
  releaseBaseUrl?: string;
  /** Test seam: replace the network download for in-process calls. */
  fetchAsset?: (url: string) => Promise<Uint8Array>;
};

export type InstalledCloudflaredBinary = {
  readonly path: string;
  readonly version: string;
  readonly platform: CloudflaredPlatform;
  readonly arch: CloudflaredArch;
  readonly releaseAsset: string;
  readonly sha256: string;
  /** True when an already-verified binary was present; no download happened. */
  readonly reused: boolean;
};

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isArchive(releaseAsset: string): boolean {
  return releaseAsset.endsWith('.tgz') || releaseAsset.endsWith('.tar.gz');
}

/** Read `file` or return null when it does not exist (any other error propagates). */
async function readIfPresent(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function download(url: string, fetchAsset?: InstallCloudflaredOptions['fetchAsset']): Promise<Buffer> {
  if (fetchAsset) return Buffer.from(await fetchAsset(url));
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new CloudflaredInstallError(
      'download-failed',
      `Could not download ${url}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (response.status === 404) {
    throw new CloudflaredInstallError('asset-missing', `Release asset not found (HTTP 404): ${url}`);
  }
  if (!response.ok) {
    throw new CloudflaredInstallError(
      'download-failed',
      `Release asset download failed with HTTP ${response.status}: ${url}`,
    );
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Minimal ustar reader for the darwin `.tgz` assets: walk 512-byte headers,
 * return the regular-file entry whose basename is `fileName`. The archive
 * SHA-256 has already been verified when this runs; the entries are sized in
 * the tar header (octal), not guessed.
 */
function extractTarGzEntry(archive: Buffer, fileName: string): Buffer {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive);
  } catch (error) {
    throw new CloudflaredInstallError(
      'asset-missing',
      `Release asset is not a valid gzip archive: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = (start: number, length: number): string =>
    tar.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
  for (let offset = 0; offset + 512 <= tar.length;) {
    const name = text(offset, 100);
    const size = Number.parseInt(text(offset + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(tar[offset + 156] ?? 0);
    const dataStart = offset + 512;
    if ((type === '0' || type === '\0') && path.basename(name) === fileName && Number.isFinite(size)) {
      return tar.subarray(dataStart, dataStart + size);
    }
    offset = dataStart + Math.ceil((Number.isFinite(size) ? size : 0) / 512) * 512;
  }
  throw new CloudflaredInstallError('asset-missing', `Release archive does not contain ${fileName}.`);
}

/** Write the verified bytes atomically: temp file in the target dir, then rename. */
async function installAtomically(installDir: string, destination: string, bytes: Uint8Array): Promise<void> {
  await fs.mkdir(installDir, { recursive: true });
  const tempPath = path.join(
    installDir,
    `.${path.basename(destination)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await fs.writeFile(tempPath, bytes, { mode: 0o755 });
    await fs.chmod(tempPath, 0o755);
    await fs.rename(tempPath, destination);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw new CloudflaredInstallError(
      'install-failed',
      `Could not install ${destination}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function installCloudflared(
  options: InstallCloudflaredOptions = {},
): Promise<InstalledCloudflaredBinary> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const version = options.version ?? CLOUDFLARED_PINNED_VERSION;
  const pins = options.pins ?? CLOUDFLARED_BINARY_PINS;
  const pin = pins.find(
    (entry) => entry.platform === platform && entry.arch === arch && entry.version === version,
  );
  if (!pin) {
    throw new CloudflaredInstallError(
      'unsupported-platform',
      `No pinned cloudflared ${version} binary for platform=${platform} arch=${arch}.`,
    );
  }
  const rootDir = options.rootDir ?? defaultCloudflaredBinaryRoot();
  const installDir = path.join(rootDir, pin.version);
  const destination = path.join(installDir, pin.executableName);

  const existing = await readIfPresent(destination);
  if (existing) {
    if (sha256(existing) === pin.executableSha256) {
      return {
        path: destination,
        version: pin.version,
        platform: pin.platform,
        arch: pin.arch,
        releaseAsset: pin.releaseAsset,
        sha256: pin.executableSha256,
        reused: true,
      };
    }
    if (!options.force) {
      throw new CloudflaredInstallError(
        'existing-binary-corrupt',
        `Existing ${destination} does not match the pinned SHA-256 ${pin.executableSha256}; `
          + 'refusing to replace it silently (re-run with --force to reinstall the verified asset).',
      );
    }
  }

  const url = `${options.releaseBaseUrl ?? CLOUDFLARED_RELEASE_BASE_URL}/${pin.version}/${pin.releaseAsset}`;
  const asset = await download(url, options.fetchAsset);
  const assetSha256 = sha256(asset);
  if (assetSha256 !== pin.releaseAssetSha256) {
    throw new CloudflaredInstallError(
      'checksum-mismatch',
      `Release asset ${pin.releaseAsset} checksum mismatch: expected ${pin.releaseAssetSha256}, `
        + `got ${assetSha256}; nothing was written.`,
    );
  }
  const executable = isArchive(pin.releaseAsset)
    ? extractTarGzEntry(asset, pin.executableName)
    : asset;
  const executableSha256 = sha256(executable);
  if (executableSha256 !== pin.executableSha256) {
    throw new CloudflaredInstallError(
      'checksum-mismatch',
      `Extracted ${pin.executableName} checksum mismatch: expected ${pin.executableSha256}, `
        + `got ${executableSha256}; nothing was written.`,
    );
  }
  await installAtomically(installDir, destination, executable);
  return {
    path: destination,
    version: pin.version,
    platform: pin.platform,
    arch: pin.arch,
    releaseAsset: pin.releaseAsset,
    sha256: executableSha256,
    reused: false,
  };
}
