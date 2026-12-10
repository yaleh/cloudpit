/**
 * The slash menu must surface agy's own commands and widening sources.
 *
 * Two arms:
 *   ① the pure filter: a `/`-query must find the provider's namespaced commands
 *     (`/quay:execute`, `/swarm`) AND legacy `$`-prefixed skills, because the
 *     composer can only ever type `/`; a typed namespace (`quay:`) still narrows
 *     to a prefix.
 *   ② the hook: the composer merges three sources — built-in/custom commands,
 *     provider skills, and the provider's runtime-advertised ACP commands —
 *     normalizes a bare advertised name to `/name`, and keeps one row per name.
 *
 * Falsifiable: restore the old `name.startsWith('/<query>')` comparison and the
 * `$workspace-skill` case reds; drop the `api.providers.commands` merge and the
 * `/goal`/`/swarm` cases red.
 *
 * Run: npx vitest run src/modules/chat-composer/tests/slashCommandMatching.test.ts
 */
import assert from 'node:assert/strict';

import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { filterSlashCommands, useSlashCommands } from '@/modules/chat-composer/hooks/menus/useSlashCommands';
import type { LLMProvider, Project, SlashCommand } from '@/shared/types';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  skills: vi.fn(),
  commands: vi.fn(),
}));

vi.mock('@/shared/api', () => ({
  api: {
    commands: { list: mocks.list },
    providers: {
      skills: mocks.skills,
      commands: mocks.commands,
    },
  },
}));

const PROJECT = {
  projectId: 'slash-project',
  path: '/workspace/slash',
  fullPath: '/workspace/slash',
} as Project;
const PROVIDER = 'agy' as LLMProvider;

const commandNames = (commands: SlashCommand[]): string[] => commands.map((command) => command.name);

describe('slash command matching', () => {
  it('finds provider commands and $ skills from the same / query', () => {
    const commands: SlashCommand[] = [
      { name: '/quay:execute' },
      { name: '/swarm' },
      { name: '/goal' },
      { name: '$workspace-skill' },
      { name: '$legacy-skill' },
    ];

    assert.deepEqual(commandNames(filterSlashCommands(commands, 'q')), ['/quay:execute']);
    assert.deepEqual(commandNames(filterSlashCommands(commands, 's')), ['/swarm']);
    assert.deepEqual(
      commandNames(filterSlashCommands(commands, 'workspace')),
      ['$workspace-skill'],
      'a legacy `$` skill must be reachable from a `/` query',
    );
    assert.deepEqual(
      commandNames(filterSlashCommands(commands, 'quay:')),
      ['/quay:execute'],
      'typing a namespace still narrows to the prefix',
    );
  });

  it('merges ACP-advertised commands with skills and keeps one row per name', async () => {
    mocks.list.mockResolvedValue({
      ok: true,
      json: async () => ({ builtIn: [], custom: [] }),
    });
    // Three physical agy builtin directories all declare `name: swarm`; the
    // menu must draw the same command once.
    mocks.skills.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          skills: [
            { name: 'swarm', description: 'skill swarm', command: '/swarm', scope: 'system', sourcePath: '/a' },
            { name: 'swarm', description: 'skill swarm', command: '/swarm', scope: 'system', sourcePath: '/b' },
          ],
        },
      }),
    });
    mocks.commands.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          commands: [
            { name: 'goal', description: 'run to a goal' },
            { name: 'swarm', description: 'run a swarm' },
          ],
        },
      }),
    });

    const view = renderHook(() => useSlashCommands({
      selectedProject: PROJECT,
      provider: PROVIDER,
      input: '',
      setInput: () => {},
      textareaRef: { current: document.createElement('textarea') },
      onExecuteCommand: () => {},
    }));

    await waitFor(() => {
      expect(view.result.current.slashCommands.length).toBe(2);
    });

    const names = commandNames(view.result.current.slashCommands).sort();
    expect(names).toEqual(['/goal', '/swarm']);
    expect(names.filter((name) => name === '/swarm')).toHaveLength(1);
    const goal = view.result.current.slashCommands.find((command) => command.name === '/goal');
    expect(goal?.type).toBe('provider-command');
    expect(goal?.description).toBe('run to a goal');
  });

  it('maps codebuddy bare advertised names to /name and inserts without executing', async () => {
    mocks.list.mockResolvedValue({
      ok: true,
      json: async () => ({ builtIn: [], custom: [] }),
    });
    mocks.skills.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { skills: [] } }),
    });
    // What `GET /api/providers/codebuddy/commands` answers: the ACP frame's
    // bare names, never carrying a leading slash.
    mocks.commands.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          commands: [
            { name: 'goal', description: 'Run until the specified goal is completely finished' },
            { name: 'compact', description: 'Compact the conversation' },
          ],
        },
      }),
    });

    const setInput = vi.fn();
    const onExecuteCommand = vi.fn();
    const view = renderHook(() => useSlashCommands({
      selectedProject: PROJECT,
      provider: 'codebuddy' as LLMProvider,
      input: '',
      setInput,
      textareaRef: { current: document.createElement('textarea') },
      onExecuteCommand,
    }));

    await waitFor(() => {
      expect(view.result.current.slashCommands.length).toBe(2);
    });

    expect(commandNames(view.result.current.slashCommands).sort()).toEqual(['/compact', '/goal']);
    const goal = view.result.current.slashCommands.find((command) => command.name === '/goal');
    expect(goal?.type).toBe('provider-command');
    expect(goal?.description).toBe('Run until the specified goal is completely finished');

    // A provider command is inserted into the composer, never executed: the
    // agent itself interprets `/goal`, the app only completes the text.
    view.result.current.handleCommandSelect(goal ?? null, 0, false);
    expect(onExecuteCommand).not.toHaveBeenCalled();
    expect(setInput).toHaveBeenCalledWith('/goal ');
  });
});
