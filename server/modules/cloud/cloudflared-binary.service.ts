/**
 * Pinned cloudflared binary resolver (M2-2).
 *
 * Remote access runs one local `cloudflared` process per instance. The binary is
 * pinned by release tag AND by SHA-256, so a resolver never runs "whatever file
 * happens to sit at that path": the bytes on disk must match the pin or the
 * call throws. `resolved.platform`/`resolved.arch` are the selected pin's, not
 * the host's, which is what makes the same call testable on one machine.
 *
 * The pins below were read from the official release `2026.12.1` on
 * 2026-12-17. For `darwin` the release asset is a `.tgz`, so
 * `releaseAssetSha256` is the archive hash and `executableSha256` is the hash
 * of the `cloudflared` executable after extraction; for the other platforms
 * the two values are identical. Only architectures with a pinned executable are
 * supported — an unknown target fails closed instead of guessing a URL.
 *
 * This module is a leaf: node builtins only, no `server/modules/**` imports.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const CLOUDFLARED_PINNED_VERSION = '2026.12.1';
export const CLOUDFLARED_BINARY_ROOT_ENV = 'CLOUDFLARED_BINARY_ROOT';

export type CloudflaredPlatform = 'linux' | 'darwin' | 'win32';
export type CloudflaredArch = 'x64' | 'arm64';

export type CloudflaredBinaryPin = {
  readonly version: string;
  readonly platform: CloudflaredPlatform;
  readonly arch: CloudflaredArch;
  /** Official release asset name (a `.tgz` on darwin, an executable elsewhere). */
  readonly releaseAsset: string;
  readonly releaseAssetSha256: string;
  /** File name the installer writes under `<rootDir>/<version>/`. */
  readonly executableName: string;
  readonly executableSha256: string;
};

export const CLOUDFLARED_BINARY_PINS: readonly CloudflaredBinaryPin[] = [
  {
    version: CLOUDFLARED_PINNED_VERSION,
    platform: 'linux',
    arch: 'x64',
    releaseAsset: 'cloudflared-linux-amd64',
    releaseAssetSha256: '0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657',
    executableName: 'cloudflared',
    executableSha256: '0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657',
  },
  {
    version: CLOUDFLARED_PINNED_VERSION,
    platform: 'linux',
    arch: 'arm64',
    releaseAsset: 'cloudflared-linux-arm64',
    releaseAssetSha256: 'b577984c074b37547753266775915340caf31b43893d26f62093bec172b89ae9',
    executableName: 'cloudflared',
    executableSha256: 'b577984c074b37547753266775915340caf31b43893d26f62093bec172b89ae9',
  },
  {
    version: CLOUDFLARED_PINNED_VERSION,
    platform: 'darwin',
    arch: 'x64',
    releaseAsset: 'cloudflared-darwin-amd64.tgz',
    releaseAssetSha256: '647e4c9fdad530636928e855c40a8d612c54d3901e3082382589a459204d30b4',
    executableName: 'cloudflared',
    executableSha256: '74334170b013434334d5575d868b82006fed7a69ce8de14639382a6c4608b43e',
  },
  {
    version: CLOUDFLARED_PINNED_VERSION,
    platform: 'darwin',
    arch: 'arm64',
    releaseAsset: 'cloudflared-darwin-arm64.tgz',
    releaseAssetSha256: '9d632cca1a44988dc173a7de348589e5b0bdb67d37903f0474dfb0d62215aebb',
    executableName: 'cloudflared',
    executableSha256: '872ccacd4f19360dd8a96f24b80bdae766ed7a8771cf3b8d69dbad864d6da079',
  },
  {
    version: CLOUDFLARED_PINNED_VERSION,
    platform: 'win32',
    arch: 'x64',
    releaseAsset: 'cloudflared-windows-amd64.exe',
    releaseAssetSha256: 'a2d069c637a199e208a83fc38247ae7cccd128d90d2335ed74f31224cb83db3b',
    executableName: 'cloudflared.exe',
    executableSha256: 'a2d069c637a199e208a83fc38247ae7cccd128d90d2335ed74f31224cb83db3b',
  },
];

export type CloudflaredBinaryErrorCode = 'unsupported-platform' | 'binary-missing' | 'checksum-mismatch';

export class CloudflaredBinaryError extends Error {
  readonly code: CloudflaredBinaryErrorCode;

  constructor(code: CloudflaredBinaryErrorCode, message: string) {
    super(message);
    this.name = 'CloudflaredBinaryError';
    this.code = code;
  }
}

export type ResolveCloudflaredBinaryOptions = {
  platform?: string;
  arch?: string;
  version?: string;
  rootDir?: string;
  /** Test seam: a deterministic pin table can replace the shipped one. */
  pins?: readonly CloudflaredBinaryPin[];
};

export type ResolvedCloudflaredBinary = {
  readonly path: string;
  readonly version: string;
  readonly platform: CloudflaredPlatform;
  readonly arch: CloudflaredArch;
  readonly releaseAsset: string;
  readonly sha256: string;
};

/** Default install root; the version directory is appended by the resolver. */
export function defaultCloudflaredBinaryRoot(): string {
  const override = process.env[CLOUDFLARED_BINARY_ROOT_ENV]?.trim();
  if (override) return override;
  return path.join(homedir(), '.cloudpit', 'bin', 'cloudflared');
}

/**
 * Select the pin for `platform`/`arch`/`version`, read the installed binary and
 * verify its SHA-256. Throws `CloudflaredBinaryError` (code included) rather
 * than returning an unverified path.
 */
export function resolveCloudflaredBinary(
  options: ResolveCloudflaredBinaryOptions = {},
): ResolvedCloudflaredBinary {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const version = options.version ?? CLOUDFLARED_PINNED_VERSION;
  const pins = options.pins ?? CLOUDFLARED_BINARY_PINS;
  const pin = pins.find(
    (entry) => entry.platform === platform && entry.arch === arch && entry.version === version,
  );
  if (!pin) {
    throw new CloudflaredBinaryError(
      'unsupported-platform',
      `No pinned cloudflared ${version} binary for platform=${platform} arch=${arch}.`,
    );
  }
  const rootDir = options.rootDir ?? defaultCloudflaredBinaryRoot();
  const binaryPath = path.join(rootDir, pin.version, pin.executableName);
  let bytes: Buffer;
  try {
    bytes = readFileSync(binaryPath);
  } catch (error) {
    throw new CloudflaredBinaryError(
      'binary-missing',
      `Pinned cloudflared ${pin.version} binary is absent at ${binaryPath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== pin.executableSha256) {
    throw new CloudflaredBinaryError(
      'checksum-mismatch',
      `Pinned cloudflared ${pin.version} ${pin.platform}/${pin.arch} checksum mismatch: expected ${pin.executableSha256}, got ${sha256}.`,
    );
  }
  return {
    path: binaryPath,
    version: pin.version,
    platform: pin.platform,
    arch: pin.arch,
    releaseAsset: pin.releaseAsset,
    sha256,
  };
}
