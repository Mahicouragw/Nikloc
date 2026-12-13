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
}

declare global {
  interface Window {
    Capacitor?: any;
  }
}
