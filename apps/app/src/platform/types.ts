/**
 * Every platform-specific capability sits behind this interface so the UI never
 * branches on platform. Both implementations must pass the shared contract tests
 * (see docs/DEVELOPMENT_PLAN.md §6.3).
 *
 * Phase 0 exposes only `info()`. Import, storage and database arrive in Phase 1.
 */
export type PlatformKind = 'web' | 'desktop' | 'mobile';

export interface PlatformInfo {
  kind: PlatformKind;
  /** e.g. "macos", "windows", "linux", "ios", "android", "web" */
  os: string;
  coreVersion: string;
}

export interface PlatformAdapter {
  info(): Promise<PlatformInfo>;
}
