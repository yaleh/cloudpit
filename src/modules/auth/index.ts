export { AuthProvider, useAuth } from '@/modules/auth/context/AuthContext';
export { default as ProtectedRoute } from '@/modules/auth/ProtectedRoute';
export { SharedInstanceAccessGate } from '@/modules/auth/accessGate';
export { useSharedInstanceSession } from '@/modules/auth/shared-instance/sharedInstanceSession';
export { buildSharedInstanceHeaders, fetchSharedInstance, readSharedInstancePayload } from '@/modules/auth/shared-instance/sharedInstanceRequest';
export type { PasswordChangeFailureCode, PasswordChangeResult } from '@/modules/auth/shared-instance/sharedInstancePassword';
export type { SharedInstanceRole } from '@/modules/auth/shared-instance/sharedInstanceSession';
