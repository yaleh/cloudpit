import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { LLMProviderLogo, PillBar, Pill } from '@/shared/ui';
import type { AgentContextByProvider, AgentProvider } from '@/shared/types';

type AgentSelectorSectionProps = {
  agents: AgentProvider[];
  selectedAgent: AgentProvider;
  onSelectAgent: (agent: AgentProvider) => void;
  agentContextById: AgentContextByProvider;
};

const AGENT_NAMES: Record<AgentProvider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
  agy: 'Antigravity',
  codebuddy: 'CodeBuddy',
  dsh: 'DeepSeek',
};

/**
 * The keys the tab strip reacts to. A readonly literal rather than a module-level `Set`:
 * a mutable collection here would register as module-level mutable state in the
 * architecture ratchet, while this list has to stay a compile-time constant.
 */
const NAVIGATION_KEYS = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'] as const;

/**
 * Rendered by AgentsSettingsTab to pick which agent provider the tab is configuring.
 *
 * The strip is a real `tablist`: the selected provider is the only tab in the tab order
 * and the only `aria-selected="true"` tab, arrow keys move focus across providers (and
 * select the focused one, the "selection follows focus" variant of the ARIA tabs
 * pattern), and Enter/Space keep their native button activation.
 */
export default function AgentSelectorSection({
  agents,
  selectedAgent,
  onSelectAgent,
  agentContextById,
}: AgentSelectorSectionProps) {
  const { t } = useTranslation('settings');

  const handleTablistKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (!(NAVIGATION_KEYS as readonly string[]).includes(key)) {
      return;
    }
    event.preventDefault();

    const currentIndex = agents.indexOf(selectedAgent);
    const lastIndex = agents.length - 1;
    if (lastIndex < 0) {
      return;
    }

    let nextIndex = currentIndex < 0 ? 0 : currentIndex;
    if (key === 'ArrowRight' || key === 'ArrowDown') {
      nextIndex = currentIndex < 0 || currentIndex >= lastIndex ? 0 : currentIndex + 1;
    } else if (key === 'ArrowLeft' || key === 'ArrowUp') {
      nextIndex = currentIndex <= 0 ? lastIndex : currentIndex - 1;
    } else if (key === 'Home') {
      nextIndex = 0;
    } else if (key === 'End') {
      nextIndex = lastIndex;
    }

    const nextAgent = agents[nextIndex];
    if (!nextAgent) {
      return;
    }
    if (nextAgent !== selectedAgent) {
      onSelectAgent(nextAgent);
    }
    event.currentTarget
      .querySelector<HTMLButtonElement>(`[data-settings-agent="${nextAgent}"]`)
      ?.focus();
  };

  return (
    <div
      className="flex-shrink-0 border-b border-border px-3 py-2 md:px-4 md:py-3"
      data-testid="agent-selector-section"
    >
      <PillBar
        className="w-full flex-wrap"
        role="tablist"
        aria-orientation="horizontal"
        aria-label={t('mainTabs.agents')}
        data-testid="agent-provider-tablist"
        onKeyDown={handleTablistKeyDown}
      >
        {agents.map((agent) => {
          const isSelected = selectedAgent === agent;
          const dotColor =
            agent === 'claude' ? 'bg-blue-500' :
            agent === 'cursor' ? 'bg-purple-500' :
            agent === 'opencode' ? 'bg-zinc-500' : 'bg-foreground/60';

          return (
            <Pill
              key={agent}
              data-settings-agent={agent}
              role="tab"
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              isActive={isSelected}
              onClick={() => onSelectAgent(agent)}
              className="justify-center whitespace-nowrap"
            >
              <LLMProviderLogo provider={agent} className="h-4 w-4 flex-shrink-0" />
              <span>{AGENT_NAMES[agent]}</span>
              {agentContextById[agent].authStatus.authenticated && (
                <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${dotColor}`} />
              )}
            </Pill>
          );
        })}
      </PillBar>
    </div>
  );
}
