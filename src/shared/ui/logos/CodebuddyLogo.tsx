type CodebuddyLogoProps = {
  className?: string;
};

/**
 * Rendered by the shared LLMProviderLogo when the provider is CodeBuddy.
 *
 * CodeBuddy ships no distributable mark in this repository, so this is an
 * original terminal-prompt glyph in the same visual family as the other
 * product marks: a rounded tile with a prompt caret and an underscore. It is
 * identified to assistive tech by name, not by colour alone.
 */
const CodebuddyLogo = ({ className = 'w-5 h-5' }: CodebuddyLogoProps) => (
  <svg
    viewBox="0 0 24 24"
    role="img"
    aria-label="CodeBuddy"
    className={className}
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <rect x="2.5" y="2.5" width="19" height="19" rx="4" className="fill-foreground" />
    <path
      d="M7.2 8.4 10.8 12l-3.6 3.6M12.6 15.6h4.2"
      className="stroke-background"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export default CodebuddyLogo;
