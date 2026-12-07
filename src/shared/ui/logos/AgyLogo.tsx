type AgyLogoProps = {
  className?: string;
};

/**
 * Rendered by the shared LLMProviderLogo when the provider is Antigravity (agy).
 *
 * A stylised "A" inside an orbit: the assistant identity Antigravity uses, kept
 * as a monochrome `currentColor` mark so it themes with every surrounding row.
 */
const AgyLogo = ({ className = 'w-5 h-5' }: AgyLogoProps) => (
  <svg
    viewBox="0 0 24 24"
    role="img"
    aria-label="Antigravity"
    className={className}
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    xmlns="http://www.w3.org/2000/svg"
  >
    <circle cx="12" cy="12" r="9" />
    <path d="M8.5 15.5 12 7l3.5 8.5" />
    <path d="M9.9 13h4.2" />
    <circle cx="17.5" cy="6.5" r="1.3" fill="currentColor" stroke="none" />
  </svg>
);

export default AgyLogo;
