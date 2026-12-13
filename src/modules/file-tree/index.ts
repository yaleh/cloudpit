export { default as FileTree } from '@/modules/file-tree/FileTree';
export {
  invalidateProjectFileIndex,
  loadProjectFileIndex,
  refreshProjectFileIndex,
  resolveFileIndexProjectId,
  useProjectFileIndex,
} from '@/modules/file-tree/hooks/useProjectFileIndex';
export type {
  LoadProjectFileIndexOptions,
  ProjectFileIndexEntry,
} from '@/modules/file-tree/hooks/useProjectFileIndex';
