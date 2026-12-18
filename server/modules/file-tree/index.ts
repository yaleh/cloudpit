// fileTreeRoutes: used by the server entrypoint to mount the complete authenticated File Tree API at `/api/file-tree`.
export { fileTreeRoutes } from '@/modules/file-tree/file-tree.module.js';
// createFileTreeRouter: the composition seam the shared-instance proxy/file/terminal
// criterion mounts to exercise Reader/Writer authorization against the real router.
export { createFileTreeRouter } from '@/modules/file-tree/file-tree.routes.js';
