import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

/**
 * Entering @-mention mode is the activation that revalidates the shared file
 * index: the dropdown may need to offer a file written outside the app since
 * this tab loaded. The readings:
 *
 *  - typing `@` fires exactly one refresh, and typing the rest of the query
 *    does not fire another per keystroke;
 *  - switching the selected project while the dropdown is open fires exactly
 *    one more refresh, for the new project.
 *
 * The index hook itself is mocked: it has its own criterion
 * (`file-tree/tests/projectFileIndex.test.tsx`), and this file is only about
 * which activation triggers the revalidation.
 */

const state = vi.hoisted(() => {
  // One stable result: a fresh array every render would make `useFileMentions`
  // recompute its filtered list forever.
  const emptyIndex = { files: [] as Array<{ name: string; path: string }>, loading: false };
  return {
    refreshProjectFileIndex: vi.fn(),
    useProjectFileIndex: vi.fn(() => emptyIndex),
  };
});

vi.mock('@/modules/file-tree', () => ({
  refreshProjectFileIndex: state.refreshProjectFileIndex,
  useProjectFileIndex: state.useProjectFileIndex,
}));

import { useFileMentions } from '@/modules/chat-composer/hooks/attachments/useFileMentions';

// The hook's own project shape, so this file needs no import from shared types.
type SelectedProject = Parameters<typeof useFileMentions>[0]['selectedProject'];

const PROJECT_A = { projectId: 'project-a', path: '/repo-a' } as unknown as SelectedProject;
const PROJECT_B = { projectId: 'project-b', path: '/repo-b' } as unknown as SelectedProject;

type MentionProps = {
  input: string;
  project: SelectedProject;
};

const renderMentions = (input: string) =>
  renderHook(
    ({ input: currentInput, project }: MentionProps) =>
      useFileMentions({
        selectedProject: project,
        input: currentInput,
        setInput: () => undefined,
        textareaRef: { current: null },
      }),
    { initialProps: { input, project: PROJECT_A } },
  );

const moveCaretToEnd = (
  result: { current: { setCursorPosition: (position: number) => void } },
  input: string,
) => {
  act(() => {
    result.current.setCursorPosition(input.length);
  });
};

beforeEach(() => {
  state.refreshProjectFileIndex.mockReset();
  state.useProjectFileIndex.mockClear();
});

test('entering @-mention mode refreshes the index once; further typing does not refetch', async () => {
  const { result, rerender } = renderMentions('hello');
  moveCaretToEnd(result, 'hello');
  assert.equal(state.refreshProjectFileIndex.mock.calls.length, 0, 'plain text is not a mention');

  rerender({ input: '@', project: PROJECT_A });
  moveCaretToEnd(result, '@');
  await waitFor(() => assert.equal(state.refreshProjectFileIndex.mock.calls.length, 1));
  assert.deepEqual(state.refreshProjectFileIndex.mock.calls[0], ['project-a']);

  rerender({ input: '@c', project: PROJECT_A });
  moveCaretToEnd(result, '@c');
  rerender({ input: '@cod', project: PROJECT_A });
  moveCaretToEnd(result, '@cod');

  assert.equal(
    state.refreshProjectFileIndex.mock.calls.length,
    1,
    'typing the rest of the query stays on the same mention session',
  );
});

test('switching projects while the mention dropdown is open refreshes the new project', async () => {
  const { result, rerender } = renderMentions('@coding-');
  moveCaretToEnd(result, '@coding-');
  await waitFor(() => assert.equal(state.refreshProjectFileIndex.mock.calls.length, 1));
  assert.deepEqual(state.refreshProjectFileIndex.mock.calls[0], ['project-a']);

  rerender({ input: '@coding-', project: PROJECT_B });
  await waitFor(() => assert.equal(state.refreshProjectFileIndex.mock.calls.length, 2));
  assert.deepEqual(state.refreshProjectFileIndex.mock.calls[1], ['project-b']);
});
