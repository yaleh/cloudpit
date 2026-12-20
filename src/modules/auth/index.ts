export { AuthProvider, useAuth } from '@/modules/auth/context/AuthContext';
export { default as ProtectedRoute } from '@/modules/auth/ProtectedRoute';
export { SharedInstanceAccessGate } from '@/modules/auth/accessGate';
export { BrowserSessionDeviceAuthorizationRoute } from '@/modules/auth/BrowserSessionDeviceAuthorization';
export { useSharedInstanceSession } from '@/modules/auth/shared-instance/sharedInstanceSession';
export { buildSharedInstanceHeaders, fetchSharedInstance, readSharedInstancePayload } from '@/modules/auth/shared-instance/sharedInstanceRequest';
export type { PasswordChangeFailureCode, PasswordChangeResult } from '@/modules/auth/shared-instance/sharedInstancePassword';
export type { SharedInstanceRole } from '@/modules/auth/shared-instance/sharedInstanceSession';
export {
  SHARED_INSTANCE_GITHUB_PATHS,
  fetchGithubLink,
  fetchGithubConfig,
  saveGithubConfig,
  startGithubBind,
  unlinkGithub,
  navigateToGithub,
} from '@/modules/auth/shared-instance/sharedInstanceGithub';
export type {
  GithubLinkStatus,
  GithubOAuthConfigReading,
  GithubOAuthConfigSaveInput,
  GithubOAuthConfigSaveResult,
} from '@/modules/auth/shared-instance/sharedInstanceGithub';
