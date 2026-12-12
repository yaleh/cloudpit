import codebuddyOfficialLogoUrl from '@/shared/ui/logos/codebuddy-official.png';

type CodebuddyLogoProps = {
  className?: string;
};

/**
 * Rendered by the shared LLMProviderLogo when the provider is CodeBuddy.
 *
 * The mark is the official CodeBuddy product icon distributed by the vendor CLI
 * (`@tencent-ai/codebuddy-code@2.190.0`, `vendor/assets/icon.png`, 150×150), copied
 * here byte-for-byte as `codebuddy-official.png`. The published brand centre's
 * `assets/codebuddy-icon.svg` was not reachable from this environment, so the
 * task's documented PNG fallback is the selected branch; the source, SHA-256,
 * size, retrieval date and attribution are recorded in
 * `docs/evidence/gap-codebuddy-official-logo.json`.
 *
 * `object-contain` keeps the intrinsic square aspect ratio inside whatever size
 * box the caller's className sets — the 12/14px sidebar rows through the 24px
 * account header — and the artwork is rendered unaltered, with no recolouring or
 * colour-altering effect added. The accessible name is the provider name and is
 * carried by a single `img` node.
 */
const CodebuddyLogo = ({ className = 'w-5 h-5' }: CodebuddyLogoProps) => (
  <img
    src={codebuddyOfficialLogoUrl}
    alt="CodeBuddy"
    role="img"
    aria-label="CodeBuddy"
    draggable={false}
    className={`object-contain ${className}`}
  />
);

export default CodebuddyLogo;
