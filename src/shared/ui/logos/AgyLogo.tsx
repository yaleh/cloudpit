import antigravityLogoUrl from '@/shared/ui/logos/antigravity-official.svg';

type AgyLogoProps = {
  className?: string;
};

/**
 * Rendered by the shared LLMProviderLogo when the provider is Antigravity (agy).
 *
 * The mark is the official Google Antigravity product icon, shipped as a local
 * asset (`antigravity-official.svg`, downloaded from the press page at
 * https://antigravity.google/press/). Rendering the official file — rather than
 * re-drawing an approximation — keeps the original artwork and colours.
 *
 * `object-contain` keeps the intrinsic aspect ratio inside whatever size box the
 * caller's className sets, so the 12/14px sidebar rows and the 32px message
 * header both render undistorted. The accessible name is the provider name and
 * is carried by a single `img` node.
 */
const AgyLogo = ({ className = 'w-5 h-5' }: AgyLogoProps) => (
  <img
    src={antigravityLogoUrl}
    alt="Antigravity"
    role="img"
    aria-label="Antigravity"
    draggable={false}
    className={`object-contain ${className}`}
  />
);

export default AgyLogo;
