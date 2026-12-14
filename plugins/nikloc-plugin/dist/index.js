// ============================================================================
// Nikloc plugin — web implementation (prebuilt, no bundler required)
// ----------------------------------------------------------------------------
// On a real Android device the native bridge provides these methods. In a
// desktop browser we DON'T implement them; callers (services/*) already detect
// the missing plugin and provide graceful fallbacks. registerPlugin still
// registers a "Nikloc" entry so feature detection behaves consistently.
// ============================================================================

import { registerPlugin } from '@capacitor/core';

const NOT_IMPLEMENTED = () => Promise.reject(
  new Error('Nikloc native plugin is only available on Android (Capacitor).')
);

export const Nikloc = registerPlugin('Nikloc', {
  web: () => ({
    checkBiometry: NOT_IMPLEMENTED,
    authenticateBiometric: NOT_IMPLEMENTED,
    startSpeechRecognition: NOT_IMPLEMENTED,
    stopSpeechRecognition: NOT_IMPLEMENTED,
    listInstalledApps: NOT_IMPLEMENTED,
    startAlarm: NOT_IMPLEMENTED,
    stopAlarm: NOT_IMPLEMENTED,
    isAlarmPlaying: NOT_IMPLEMENTED,
    startPanicDetection: NOT_IMPLEMENTED,
    stopPanicDetection: NOT_IMPLEMENTED,
    configureEmergencyContacts: NOT_IMPLEMENTED,
    sendEmergencySms: NOT_IMPLEMENTED,
    setLockedState: NOT_IMPLEMENTED,
    getSecurityPosture: NOT_IMPLEMENTED,
    enforceQuickLock: NOT_IMPLEMENTED,
    openAppSettings: NOT_IMPLEMENTED,
    showFakeCallOverlay: NOT_IMPLEMENTED,
    launchApp: NOT_IMPLEMENTED,
    lockScreen: NOT_IMPLEMENTED,
    isDeviceAdminActive: NOT_IMPLEMENTED,
    openDeviceAdminSettings: NOT_IMPLEMENTED,
    enrollVoice: NOT_IMPLEMENTED,
    getAppVersionInfo: NOT_IMPLEMENTED,
    getUpdateInfo: NOT_IMPLEMENTED,
    canInstallUpdates: NOT_IMPLEMENTED,
    openInstallPermissionSettings: NOT_IMPLEMENTED,
    downloadUpdate: NOT_IMPLEMENTED,
    installUpdate: NOT_IMPLEMENTED,
    resumeInstall: NOT_IMPLEMENTED,
    cancelUpdate: NOT_IMPLEMENTED,
    cleanupUpdateCache: NOT_IMPLEMENTED
  })
});

export default Nikloc;
