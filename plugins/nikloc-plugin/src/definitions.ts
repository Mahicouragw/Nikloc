/* eslint-disable */
// Type definitions for the Nikloc native plugin.
// These document the contract between the web app and the native (Android)
// implementation in android/src/main/java/com/nikloc/plugin/NiklocPlugin.java.

export interface LaunchAppOptions {
  packageName: string;
}

export interface LaunchAppResult {
  ok: boolean;
  /** Present only when ok is false. */
  error?: string;
  method?: 'native' | 'web-fallback';
}

export interface LockScreenResult {
  ok?: boolean;
  error?: string;
}

export interface DeviceAdminResult {
  active: boolean;
}

export interface EnrollVoiceOptions {
  profileId: string;
  name: string;
}

export interface EnrollVoiceResult {
  enrolled: boolean;
  reason?: string;
}

export interface CheckBiometryResult {
  isAvailable: boolean;
  reason: string;
  strongBiometry: boolean;
  hasDeviceCredential: boolean;
  biometryType?: string;
  biometryTypes?: string[];
}

export interface AuthenticateBiometricOptions {
  reason?: string;
  allowDeviceCredential?: boolean;
  useBiometric?: boolean;
}

export interface AuthenticateBiometricResult {
  verified: boolean;
}

export interface SpeechRecognitionOptions {
  /** BCP-47 language tag, e.g. "en-US". */
  lang?: string;
  maxResults?: number;
}

export interface SpeechRecognitionResult {
  transcript: string;
  confidence: number;
  isFinal: boolean;
}

export interface InstalledApp {
  packageName: string;
  name: string;
}

export interface ListInstalledAppsResult {
  apps: InstalledApp[];
}

export interface AlarmOptions {
  kind?: 'alarm' | 'ring';
  forceMaxVolume?: boolean;
  vibrate?: boolean;
}

export interface AlarmResult {
  ok: boolean;
  volumeForced?: boolean;
  /** Set when a DND/volume policy prevented raising the volume. */
  warning?: string | null;
}

export interface PanicDetectionOptions {
  /** Acceleration magnitude (m/s²) that counts as a shake hit. */
  threshold?: number;
  cooldownMs?: number;
}

export interface PanicDetectionResult {
  ok: boolean;
  sensorAvailable: boolean;
  note?: string;
}

export interface EmergencyContactsOptions {
  armed?: boolean;
  /** "name|phone" per line — written to NATIVE storage only. */
  numbers?: string;
}

export interface SecurityPosture {
  deviceSecure: boolean;
  deviceAdminActive: boolean;
  /** True only when Nikloc is provisioned as Device Owner. */
  deviceOwner?: boolean;
  powerKeyShortcutSupported: boolean;
  /** Always false: Android exposes no API to block the power menu. */
  canBlockPowerMenu: boolean;
  /** True: Back/back-gesture is swallowed natively while the lock screen is up. */
  canBlockBackButton?: boolean;
  /** True only in lock-task mode (Device Owner allowlisted). */
  canBlockNotificationShade?: boolean;
  note: string;
}

export interface SetLockedStateOptions {
  /** true while Nikloc's own lock screen is visible, false when it hides. */
  locked: boolean;
}

export interface SetLockedStateResult {
  ok: boolean;
  locked?: boolean;
  lockTaskAllowed?: boolean;
  reason?: string;
}

export interface NiklocPlugin {
  /** Detect fingerprint / face / device-credential availability. */
  checkBiometry(): Promise<CheckBiometryResult>;
  /** Prompt via AndroidX BiometricPrompt (fingerprint / face / PIN). */
  authenticateBiometric(
    options: AuthenticateBiometricOptions
  ): Promise<AuthenticateBiometricResult>;
  /** Native speech-to-text (Android WebView has no Web Speech API). */
  startSpeechRecognition(
    options: SpeechRecognitionOptions
  ): Promise<SpeechRecognitionResult>;
  /** Abort an in-flight speech recognition session. */
  stopSpeechRecognition(): Promise<void>;
  /** List launchable apps installed on the device (for the App Lock picker). */
  listInstalledApps(): Promise<ListInstalledAppsResult>;
  /** Launch an installed app by its Android package name. */
  launchApp(options: LaunchAppOptions): Promise<LaunchAppResult>;
  /** Immediately lock the device (requires Device Admin to be enabled). */
  lockScreen(): Promise<LockScreenResult>;
  /** Whether Nikloc is an active device administrator. */
  isDeviceAdminActive(): Promise<DeviceAdminResult>;
  /** Open system Device Admin settings so the user can enable Nikloc. */
  openDeviceAdminSettings(): Promise<void>;
  /** Hook for server-side voice enrollment (app-level, best-effort). */
  enrollVoice(options: EnrollVoiceOptions): Promise<EnrollVoiceResult>;

  /** Play the alarm/ringtone on the ALARM stream, optionally at max volume. */
  startAlarm(options: AlarmOptions): Promise<AlarmResult>;
  stopAlarm(): Promise<void>;
  isAlarmPlaying(): Promise<{ playing: boolean }>;

  /** Start/stop the accelerometer shake (panic) detector. */
  startPanicDetection(options?: PanicDetectionOptions): Promise<PanicDetectionResult>;
  stopPanicDetection(): Promise<void>;

  /** Mirror trusted contacts + armed flag into native storage for SMS. */
  configureEmergencyContacts(options: EmergencyContactsOptions): Promise<{
    armed: boolean;
    smsPermission: string;
  }>;
  /** Send the emergency SMS. Destination comes from native storage only. */
  sendEmergencySms(options: { message?: string; kind?: string }): Promise<{
    ok: boolean;
    detail: string;
  }>;

  /**
   * Native lock-screen hardening while Nikloc's own lock screen is showing:
   * blocks the Back button/gesture, hides the system bars (best-effort shade
   * block), and enters lock-task mode when Nikloc is allowlisted.
   */
  setLockedState(options: SetLockedStateOptions): Promise<SetLockedStateResult>;
  getSecurityPosture(): Promise<SecurityPosture>;
  /** Device-policy: lock the device after N seconds of screen-off. */
  enforceQuickLock(options?: { timeoutSeconds?: number }): Promise<{
    ok: boolean;
    timeoutSeconds: number;
  }>;
  openAppSettings(): Promise<void>;

  /** Bring the app forward over the lockscreen for the fake-call screen. */
  showFakeCallOverlay(): Promise<{ ok: boolean }>;

  // ---------------------------------------------------------------------
  // In-app APK update (self-cleaning)
  // ---------------------------------------------------------------------
  /** Installed versionName / versionCode read from the APK, not from JS. */
  getAppVersionInfo(): Promise<AppVersionInfo>;
  /** Version info + install permission + cache directory state. */
  getUpdateInfo(): Promise<UpdateInfo>;
  /** canRequestPackageInstalls() — Android 8+ "Install unknown apps". */
  canInstallUpdates(): Promise<{ allowed: boolean; requiresPermission: boolean }>;
  /** Open the system "Install unknown apps" screen for Nikloc. */
  openInstallPermissionSettings(): Promise<{ opened: boolean; alreadyAllowed?: boolean }>;
  /**
   * Download an https APK to cacheDir/updates/update.apk, always overwriting.
   * Emits `updateProgress` { bytes, total, percent }.
   */
  downloadUpdate(options: { url: string }): Promise<DownloadUpdateResult>;
  /** Launch the package installer for the downloaded APK. */
  installUpdate(): Promise<InstallUpdateResult>;
  /** Re-attempt the install after the user granted the permission. */
  resumeInstall(): Promise<InstallUpdateResult>;
  /** Abort a download in flight and delete any partial file. */
  cancelUpdate(): Promise<{ ok: boolean }>;
  /** Delete every cached update payload. Runs on app start automatically. */
  cleanupUpdateCache(): Promise<{ ok: boolean; removed: number }>;
}

declare global {
  interface Window {
    Capacitor?: any;
  }
}

/** Events the native side emits that the web layer listens for. */
export interface AppVersionInfo {
  versionName: string | null;
  versionCode: number;
  packageName: string | null;
}

export interface UpdateInfo extends AppVersionInfo {
  /** True when the app may launch the package installer right now. */
  canInstall: boolean;
  /** True on Android 8+, where the user must grant "Install unknown apps". */
  requiresInstallPermission: boolean;
  /** Bytes currently held in cacheDir/updates. */
  cachedBytes: number;
  /** Absolute path of cacheDir/updates (private, never on external storage). */
  cacheDir: string;
  /** True if a downloaded update.apk is already waiting to install. */
  cachedFileExists: boolean;
}

export interface DownloadUpdateResult {
  ok: boolean;
  /** Absolute path: <cacheDir>/updates/update.apk */
  path: string;
  bytes: number;
}

export interface InstallUpdateResult {
  ok: boolean;
  /** INSTALL_PERMISSION_REQUIRED when the installer must be unlocked first. */
  code?: string;
  requiresInstallPermission?: boolean;
  uri?: string;
  bytes?: number;
}

export interface NiklocPluginEvents {
  /** Partial speech transcript while listening. */
  speechPartial: { text: string };
  /** Shake/snatch panic gesture detected. */
  panicTriggered: { source: string; at: number };
  /** APK download progress. `total`/`percent` are -1 when unknown. */
  updateProgress: { bytes: number; total: number; percent: number };
  /** APK download failed (network, disk, cancel). */
  updateFailed: { message: string | null };
}
