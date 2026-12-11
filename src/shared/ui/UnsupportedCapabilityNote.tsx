import { PROVIDER_DESCRIPTORS } from '@/shared/constants';
import type { UnsupportedCapabilityKey } from '@/shared/constants';
import type { LLMProvider } from '@/shared/types';
import { cn } from '@/shared/utils';

type UnsupportedCapabilityNoteProps = {
  provider: LLMProvider;
  /**
   * Restrict the note to one capability-matrix field. Omit to list every reason
   * the provider descriptor states, which is what the settings panel does.
   */
  capability?: UnsupportedCapabilityKey;
  className?: string;
};

/**
 * Used by the sidebar's session menu and Settings → Agents to state why an
 * affordance this provider does not support is absent, instead of leaving it to
 * vanish. Every sentence comes from PROVIDER_DESCRIPTORS; the component holds
 * no provider branch and is deliberately non-interactive, so it cannot become a
 * second way to trigger the action it explains is unavailable.
 */
export function UnsupportedCapabilityNote({ provider, capability, className }: UnsupportedCapabilityNoteProps) {
  // Runtime provider ids are deliberately wider than `LLMProvider` (ADR-003
  // decision 2 keeps ids like `debug` out of the union), so a caller can hand
  // us an id no descriptor exists for. Staying silent is the same reading as a
  // descriptor that states no reason.
  const notes = PROVIDER_DESCRIPTORS[provider]?.unsupportedCapabilityNotes;
  if (!notes) return null;

  const wanted: UnsupportedCapabilityKey[] = capability
    ? [capability]
    : (Object.keys(notes) as UnsupportedCapabilityKey[]);
  const entries = wanted
    .map((key) => [key, notes[key]] as const)
    .filter((entry): entry is readonly [UnsupportedCapabilityKey, string] => Boolean(entry[1]));
  if (entries.length === 0) return null;

  return (
    <ul
      data-testid="unsupported-capability-note"
      className={cn('space-y-1 text-[11px] leading-snug text-muted-foreground', className)}
    >
      {entries.map(([key, text]) => (
        <li key={key} data-capability={key}>
          {text}
        </li>
      ))}
    </ul>
  );
}
