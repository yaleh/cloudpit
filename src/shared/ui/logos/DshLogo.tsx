type DshLogoProps = {
  className?: string;
};

/**
 * Rendered by the shared LLMProviderLogo when the provider is DSH (DeepSeek).
 *
 * DeepSeek ships no distributable mark in this repository, so this is an
 * original wave-and-caret glyph in the same visual family as the other product
 * marks: a rounded tile with a stylised "D" wave. It is identified to assistive
 * tech by name, not by colour alone.
 */
const DshLogo = ({ className = 'w-5 h-5' }: DshLogoProps) => (
  <svg
    viewBox="0 0 24 24"
    role="img"
    aria-label="DeepSeek"
    className={className}
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <rect x="2.5" y="2.5" width="19" height="19" rx="4" className="fill-foreground" />
    <path
      d="M7 15.2c1.4 0 2.1-1.2 3.4-1.2s2 1.2 3.4 1.2 2.1-1.2 3.2-1.2M7 10.4c1.4 0 2.1-1.2 3.4-1.2s2 1.2 3.4 1.2 2.1-1.2 3.2-1.2"
      className="stroke-background"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export default DshLogo;
