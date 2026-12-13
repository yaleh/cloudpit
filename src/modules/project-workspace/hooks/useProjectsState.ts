/**
 * React binding for the project workspace owner.
 *
 * Every rule lives in `createProjectsController` (React-free); this hook only
 * subscribes the caller to its snapshot.
 */
import {
  createProjectsController,
  type ProjectsState,
  type UseProjectsStateArgs,
} from '@/modules/project-workspace/hooks/projectsController';
import { useController } from '@/shared/hooks/useController';

export type { ProjectsState, UseProjectsStateArgs };

export function useProjectsState(inputs: UseProjectsStateArgs): ProjectsState {
  return useController(createProjectsController, inputs);
}
