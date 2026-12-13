import type { AgentCategory, AgentContextByProvider, AgentProvider, AgentSettingsProject, ClaudePermissionsState, CodexPermissionMode, CursorPermissionsState, McpProject, SkillsProject } from '@/shared/types';
import { McpServers } from '@/modules/mcp';
import { ProviderSkills } from '@/modules/skills';
import { PROVIDER_DESCRIPTORS } from '@/shared/constants';
import AccountContent from '@/modules/settings/tabs/agents-settings/sections/content/AccountContent';
import AgyCustomEndpointContent from '@/modules/settings/tabs/agents-settings/sections/content/AgyCustomEndpointContent';
import AgyServiceProfilesContent from '@/modules/settings/tabs/agents-settings/sections/content/AgyServiceProfilesContent';
import CodexProvidersContent from '@/modules/settings/tabs/agents-settings/sections/content/CodexProvidersContent';
import CodebuddyModelsContent from '@/modules/settings/tabs/agents-settings/sections/content/CodebuddyModelsContent';
import DshProfileSettingsContent from '@/modules/settings/tabs/agents-settings/sections/content/DshProfileSettingsContent';
import ModelsContent from '@/modules/settings/tabs/agents-settings/sections/content/ModelsContent';
import PermissionsContent from '@/modules/settings/tabs/agents-settings/sections/content/PermissionsContent';

type AgentCategoryContentSectionProps = {
  selectedAgent: AgentProvider;
  selectedCategory: AgentCategory;
  agentContextById: AgentContextByProvider;
  claudePermissions: ClaudePermissionsState;
  onClaudePermissionsChange: (value: ClaudePermissionsState) => void;
  cursorPermissions: CursorPermissionsState;
  onCursorPermissionsChange: (value: CursorPermissionsState) => void;
  codexPermissionMode: CodexPermissionMode;
  onCodexPermissionModeChange: (value: CodexPermissionMode) => void;
  projects: AgentSettingsProject[];
};

/** Rendered by AgentsSettingsTab to show the panel for the selected provider and category. */
export default function AgentCategoryContentSection({
  selectedAgent,
  selectedCategory,
  agentContextById,
  claudePermissions,
  onClaudePermissionsChange,
  cursorPermissions,
  onCursorPermissionsChange,
  codexPermissionMode,
  onCodexPermissionModeChange,
  projects,
}: AgentCategoryContentSectionProps) {
  const descriptor = PROVIDER_DESCRIPTORS[selectedAgent];

  return (
    <div className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-3 md:p-4">
      {selectedCategory === 'account' && (
        <AccountContent
          agent={selectedAgent}
          authStatus={agentContextById[selectedAgent].authStatus}
          onLogin={agentContextById[selectedAgent].onLogin}
        />
      )}

      {selectedCategory === 'permissions' && descriptor.permissionsPanel === 'stored-allow-rule' && (
        <PermissionsContent
          agent="claude"
          skipPermissions={claudePermissions.skipPermissions}
          onSkipPermissionsChange={(value) => {
            onClaudePermissionsChange({ ...claudePermissions, skipPermissions: value });
          }}
          allowedTools={claudePermissions.allowedTools}
          onAllowedToolsChange={(value) => {
            onClaudePermissionsChange({ ...claudePermissions, allowedTools: value });
          }}
          disallowedTools={claudePermissions.disallowedTools}
          onDisallowedToolsChange={(value) => {
            onClaudePermissionsChange({ ...claudePermissions, disallowedTools: value });
          }}
        />
      )}

      {selectedCategory === 'permissions' && descriptor.permissionsPanel === 'command-lists' && (
        <PermissionsContent
          agent="cursor"
          skipPermissions={cursorPermissions.skipPermissions}
          onSkipPermissionsChange={(value) => {
            onCursorPermissionsChange({ ...cursorPermissions, skipPermissions: value });
          }}
          allowedCommands={cursorPermissions.allowedCommands}
          onAllowedCommandsChange={(value) => {
            onCursorPermissionsChange({ ...cursorPermissions, allowedCommands: value });
          }}
          disallowedCommands={cursorPermissions.disallowedCommands}
          onDisallowedCommandsChange={(value) => {
            onCursorPermissionsChange({ ...cursorPermissions, disallowedCommands: value });
          }}
        />
      )}

      {selectedCategory === 'permissions' && descriptor.permissionsPanel === 'app-server-mode' && (
        <PermissionsContent
          agent="codex"
          permissionMode={codexPermissionMode}
          onPermissionModeChange={onCodexPermissionModeChange}
        />
      )}

      {selectedCategory === 'mcp' && (
        // AgentSettingsProject.name is populated from the DB projectId by
        // normalizeProjectForSettings, so we can map it straight through.
        <McpServers
          selectedProvider={selectedAgent}
          currentProjects={projects.map<McpProject>((project) => ({
            projectId: project.name,
            displayName: project.displayName,
            fullPath: project.fullPath,
            path: project.path,
          }))}
        />
      )}

      {selectedCategory === 'models' && (
        <div className="space-y-6">
          {/* agy's named service profiles: the implicit Google Official profile plus the
              configured gateway profiles (and the migrated legacy endpoint as a
              distinguishable `gemini-compatible` profile). It sits above the legacy route
              editor, which stays available for compatibility. */}
          {descriptor.modelPanels?.includes('service-profiles') && <AgyServiceProfilesContent />}
          {/* agy's own transport surface: the Gemini-compatible custom endpoint. It sits
              above the catalog so an operator configures the route, then picks its models. */}
          {descriptor.modelPanels?.includes('custom-endpoint') && <AgyCustomEndpointContent />}
          {descriptor.settingsPanel === 'dsh-profile' && <DshProfileSettingsContent />}
          {/* CodeBuddy's OWN user-level models.json. The row's `modelConfigKind` decides it,
              exactly like the Codex registry below: no provider-id branch here. */}
          {descriptor.modelConfigKind === 'codebuddy-models'
            && <CodebuddyModelsContent />}
          {/* The panel is chosen from the provider table, not from a provider-id branch: a
              provider whose descriptor declares an upstream registry gets the registry +
              bound model library. */}
          {descriptor.showsUpstreamProviderRegistry
            ? <CodexProvidersContent agent={selectedAgent} />
            : <ModelsContent agent={selectedAgent} />}
        </div>
      )}

      {selectedCategory === 'skills' && descriptor.showsProviderSkills !== false && (
        <ProviderSkills
          selectedProvider={selectedAgent}
          currentProjects={projects.map<SkillsProject>((project) => ({
            projectId: project.name,
            displayName: project.displayName,
            fullPath: project.fullPath,
            path: project.path,
          }))}
        />
      )}
    </div>
  );
}
