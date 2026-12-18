export { AuthProvider, useAuth } from '@/modules/auth/context/AuthContext';
export { default as ProtectedRoute } from '@/modules/auth/ProtectedRoute';
export { useSharedInstanceSession } from '@/modules/auth/sharedInstanceSession';
export { buildSharedInstanceHeaders, fetchSharedInstance, readSharedInstancePayload } from '@/modules/auth/sharedInstanceRequest';
export type { SharedInstanceRole } from '@/modules/auth/sharedInstanceSession';
