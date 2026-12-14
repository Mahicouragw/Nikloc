package com.nikloc.plugin;

import android.app.Activity;
import android.app.KeyguardManager;
import android.app.admin.DevicePolicyManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import androidx.core.content.FileProvider;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.getcapacitor.PermissionState;

import java.io.File;

/**
 * Nikloc native plugin.
 *
 * Exposes (to the web layer, as window.Capacitor.Plugins.Nikloc):
 *   - checkBiometry()              detect fingerprint / face / device credential
 *   - authenticateBiometric(...)  prompt via Android BiometricPrompt
 *   - startSpeechRecognition(...) native speech-to-text for voice commands
 *   - stopSpeechRecognition()     abort an in-flight recognition session
 *   - listInstalledApps()         launchable apps (App Lock picker)
 *   - launchApp({ packageName })   launch a protected app by package id
 *   - lockScreen()                 lock the device via DevicePolicyManager
 *   - isDeviceAdminActive()        whether Device Admin is enabled
 *   - openDeviceAdminSettings()    open system settings to enable it
 *   - enrollVoice({ profileId })   hook for server-side enrollment (no-op)
 *
 * Biometric authentication is implemented with the AndroidX Biometric API
 * (BiometricPrompt), which surfaces fingerprint and/or face depending on the
 * device. This fulfils the "Android Biometric integration" requirement without
 * an extra third-party plugin; you can still swap in @capacitor/biometric —
 * the web layer prefers it when present (see www/js/services/biometric.js).
 */
@CapacitorPlugin(
        name = "Nikloc",
        permissions = {
                // Runtime microphone permission, required for voice commands.
                @Permission(
                        alias = "microphone",
                        strings = { android.Manifest.permission.RECORD_AUDIO }
                ),
                // Emergency SMS to trusted contacts (opt-in; the user arms it).
                @Permission(
                        alias = "sms",
                        strings = { android.Manifest.permission.SEND_SMS }
                )
        }
)
public class NiklocPlugin extends Plugin {

    private ComponentName adminComponent() {
        return new ComponentName(getContext(), NiklocDeviceAdminReceiver.class);
    }

    private DevicePolicyManager dpm() {
        return (DevicePolicyManager) getContext().getSystemService(Context.DEVICE_POLICY_SERVICE);
    }

    private boolean hasDeviceCredential() {
        KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        return km != null && km.isDeviceSecure();
    }

    // ---------------------------------------------------------------------
    // Detect biometric / device-credential availability (mirrors the shape the
    // web capability service expects: { isAvailable, reason, strongBiometry,
    // hasDeviceCredential, biometryType, biometryTypes }).
    // ---------------------------------------------------------------------
    @PluginMethod
    public void checkBiometry(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            BiometricManager bm = BiometricManager.from(getContext());
            int result;
            try {
                result = bm.canAuthenticate(
                        BiometricManager.Authenticators.BIOMETRIC_WEAK
                                | BiometricManager.Authenticators.DEVICE_CREDENTIAL);
            } catch (Throwable unsupported) {
                // Some pre-API-30 stacks reject the combined mask; retry biometric-only.
                result = bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK);
            }

            boolean available = result == BiometricManager.BIOMETRIC_SUCCESS;
            ret.put("isAvailable", available);
            ret.put("reason", available ? "" : reasonFor(result));
            ret.put("strongBiometry", true);
            ret.put("hasDeviceCredential", hasDeviceCredential());
            ret.put("biometryType", "biometric");
            // Android does not reliably expose face vs fingerprint; report both so
            // the UI can offer them and the OS picks the enrolled modality.
            ret.put("biometryTypes", new Object[] { "fingerprint", "face" });
            call.resolve(ret);
        } catch (Throwable t) {
            // Never throw from a plugin method: Capacitor rethrows on its
            // handler thread and kills the process.
            ret.put("isAvailable", false);
            ret.put("reason", "Biometric check failed: " + t.getMessage());
            ret.put("hasDeviceCredential", hasDeviceCredential());
            ret.put("biometryTypes", new Object[0]);
            call.resolve(ret);
        }
    }

    private String reasonFor(int code) {
        switch (code) {
            case BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE:
                return "No biometric hardware";
            case BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE:
                return "Biometric hardware unavailable";
            case BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED:
                return "No biometrics enrolled";
            case BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED:
                return "Security update required";
            case BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED:
                return "Unsupported";
            case BiometricManager.BIOMETRIC_STATUS_UNKNOWN:
            default:
                return "Unknown";
        }
    }

    // ---------------------------------------------------------------------
    // Prompt the user with Android BiometricPrompt.
    //   options: { reason, allowDeviceCredential=true, useBiometric=true }
    //
    // Capacitor invokes @PluginMethod methods on its own background
    // HandlerThread ("CapacitorPlugins"). BiometricPrompt attaches a Fragment
    // to the host FragmentActivity, which MUST happen on the UI thread — doing
    // it off-thread throws, and Capacitor rethrows any plugin exception on its
    // handler thread, killing the whole process. So:
    //   1. everything below runs on the UI thread via activity.runOnUiThread,
    //   2. the whole body is wrapped in try/catch -> call.reject (never throw),
    //   3. the authenticator combination is chosen per API level and falls back
    //      if androidx rejects it (PromptInfo.Builder.build() throws
    //      IllegalArgumentException for unsupported combinations),
    //   4. concurrent prompts are refused instead of starting a second one.
    // ---------------------------------------------------------------------
    private volatile boolean biometricPromptActive = false;

    @PluginMethod
    public void authenticateBiometric(final PluginCall call) {
        try {
            final Activity activity = getActivity();
            if (!(activity instanceof FragmentActivity)) {
                call.reject("Biometric prompt requires an AppCompatActivity host.", "NO_ACTIVITY");
                return;
            }
            if (activity.isFinishing()
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1 && activity.isDestroyed())) {
                call.reject("The app is not in the foreground.", "NO_ACTIVITY");
                return;
            }

            final FragmentActivity fragmentActivity = (FragmentActivity) activity;
            final String reason = call.getString("reason", "Authenticate to continue");
            final boolean allowDeviceCredential = call.getBoolean("allowDeviceCredential", true);
            final boolean useBiometric = call.getBoolean("useBiometric", true);

            activity.runOnUiThread(() -> {
                try {
                    if (biometricPromptActive) {
                        call.reject("An authentication prompt is already showing.", "IN_PROGRESS");
                        return;
                    }
                    if (fragmentActivity.isFinishing() || fragmentActivity.isDestroyed()) {
                        call.reject("The app is not in the foreground.", "NO_ACTIVITY");
                        return;
                    }
                    if (fragmentActivity.getSupportFragmentManager().isStateSaved()) {
                        call.reject("The screen is not ready for authentication.", "NOT_READY");
                        return;
                    }

                    BiometricPrompt.PromptInfo promptInfo = buildPromptInfo(
                            reason, allowDeviceCredential, useBiometric);
                    if (promptInfo == null) {
                        call.reject("No usable biometric or device credential on this device.",
                                "NOT_AVAILABLE");
                        return;
                    }

                    biometricPromptActive = true;
                    BiometricPrompt prompt = new BiometricPrompt(fragmentActivity,
                            ContextCompat.getMainExecutor(getContext()),
                            new BiometricPrompt.AuthenticationCallback() {
                                @Override
                                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                                    biometricPromptActive = false;
                                    JSObject ret = new JSObject();
                                    ret.put("verified", true);
                                    call.resolve(ret);
                                }

                                @Override
                                public void onAuthenticationError(int errorCode, CharSequence errString) {
                                    biometricPromptActive = false;
                                    // User cancel is not a hard failure for callers; we still
                                    // reject but include the code so the UI can distinguish.
                                    call.reject(errString != null ? errString.toString() : "Authentication error",
                                            String.valueOf(errorCode));
                                }

                                @Override
                                public void onAuthenticationFailed() {
                                    // Transient failure; wait for success or final error.
                                }
                            });

                    prompt.authenticate(promptInfo);
                } catch (Throwable t) {
                    biometricPromptActive = false;
                    call.reject("Authentication could not start: " + t.getMessage(), "PROMPT_ERROR");
                }
            });
        } catch (Throwable t) {
            call.reject("Authentication could not start: " + t.getMessage(), "PROMPT_ERROR");
        }
    }

    /**
     * Build a PromptInfo that androidx.biometric accepts on this API level.
     * Returns null when neither biometrics nor a device credential are usable.
     */
    private BiometricPrompt.PromptInfo buildPromptInfo(
            String reason, boolean allowDeviceCredential, boolean useBiometric) {
        // Try the richest combination first and degrade gracefully. Every
        // builder.build() can throw IllegalArgumentException on a given API
        // level, so each attempt is guarded independently.
        boolean canBio;
        try {
            canBio = BiometricManager.from(getContext()).canAuthenticate(
                    BiometricManager.Authenticators.BIOMETRIC_WEAK)
                    == BiometricManager.BIOMETRIC_SUCCESS;
        } catch (Throwable t) {
            canBio = false;
        }
        boolean canCredential = allowDeviceCredential && hasDeviceCredential();

        if (useBiometric && canBio && canCredential) {
            BiometricPrompt.PromptInfo info = tryBuild(reason, () -> new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Nikloc")
                    .setDescription(reason)
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK
                            | BiometricManager.Authenticators.DEVICE_CREDENTIAL));
            if (info != null) return info;
            // Pre-API-30 style fallback (deprecated but supported everywhere).
            info = tryBuild(reason, () -> new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Nikloc")
                    .setDescription(reason)
                    .setDeviceCredentialAllowed(true));
            if (info != null) return info;
        }

        if (useBiometric && canBio) {
            BiometricPrompt.PromptInfo info = tryBuild(reason, () -> new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Nikloc")
                    .setDescription(reason)
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK)
                    .setNegativeButtonText("Cancel"));
            if (info != null) return info;
            // Some API-28/29 stacks only accept the legacy biometric-only shape.
            info = tryBuild(reason, () -> new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Nikloc")
                    .setDescription(reason)
                    .setDeviceCredentialAllowed(false)
                    .setNegativeButtonText("Cancel"));
            if (info != null) return info;
        }

        if (canCredential) {
            // Device credential only.
            BiometricPrompt.PromptInfo info = tryBuild(reason, () -> new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Nikloc")
                    .setDescription(reason)
                    .setAllowedAuthenticators(BiometricManager.Authenticators.DEVICE_CREDENTIAL));
            if (info != null) return info;
            return tryBuild(reason, () -> new BiometricPrompt.PromptInfo.Builder()
                    .setTitle("Nikloc")
                    .setDescription(reason)
                    .setDeviceCredentialAllowed(true));
        }

        return null;
    }

    private interface PromptBuilderFactory {
        BiometricPrompt.PromptInfo.Builder create();
    }

    /** Build a PromptInfo, returning null instead of throwing on unsupported devices/APIs. */
    private BiometricPrompt.PromptInfo tryBuild(String reason, PromptBuilderFactory factory) {
        try {
            return factory.create().build();
        } catch (Throwable t) {
            android.util.Log.w("Nikloc", "BiometricPrompt option rejected: " + t.getMessage());
            return null;
        }
    }

    // ---------------------------------------------------------------------
    // List installed, launchable apps so the App Lock manager can offer a real
    // picker instead of asking the user to type package names.
    // Requires the <queries> MAIN/LAUNCHER intent filter in AndroidManifest.
    // ---------------------------------------------------------------------
    @PluginMethod
    public void listInstalledApps(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        Intent main = new Intent(Intent.ACTION_MAIN, null);
        main.addCategory(Intent.CATEGORY_LAUNCHER);

        java.util.List<ResolveInfo> resolved = pm.queryIntentActivities(main, 0);
        java.util.List<JSObject> apps = new java.util.ArrayList<>();

        for (ResolveInfo info : resolved) {
            String pkg = info.activityInfo.packageName;
            if (pkg.equals(getContext().getPackageName())) continue; // skip self
            JSObject app = new JSObject();
            app.put("packageName", pkg);
            app.put("name", String.valueOf(info.loadLabel(pm)));
            apps.add(app);
        }

        // De-duplicate by package (some apps register multiple launcher icons).
        java.util.LinkedHashMap<String, JSObject> unique = new java.util.LinkedHashMap<>();
        for (JSObject a : apps) unique.put(a.getString("packageName"), a);

        JSObject ret = new JSObject();
        ret.put("apps", new com.getcapacitor.JSArray(unique.values()));
        call.resolve(ret);
    }

    // ---------------------------------------------------------------------
    // Launch a protected app by package name.
    // ---------------------------------------------------------------------
    @PluginMethod
    public void launchApp(final PluginCall call) {
        String packageName = call.getString("packageName");
        if (packageName == null || packageName.isEmpty()) {
            call.reject("Missing required option: packageName");
            return;
        }

        PackageManager pm = getContext().getPackageManager();
        final Intent launch = pm.getLaunchIntentForPackage(packageName);
        if (launch == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "App not installed on this device.");
            call.resolve(ret);
            return;
        }

        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);

        final Runnable start = () -> {
            try {
                getContext().startActivity(launch);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("method", "native");
                call.resolve(ret);
            } catch (ActivityNotFoundException | SecurityException e) {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("error", "Could not launch app: " + e.getMessage());
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("Could not launch app: " + t.getMessage(), "LAUNCH_FAILED");
            }
        };

        // If the lock screen is using lock-task/screen-pinning, leave it first:
        // Android refuses to start another app's task while pinned.
        try {
            Activity activity = getActivity();
            if (activity instanceof LockUiHost) {
                ((LockUiHost) activity).exitLockTaskThen(start);
                return;
            }
        } catch (Throwable ignored) {
        }
        start.run();
    }

    // ---------------------------------------------------------------------
    // Lock the screen immediately (requires Device Admin).
    // ---------------------------------------------------------------------
    @PluginMethod
    public void lockScreen(PluginCall call) {
        DevicePolicyManager devicePolicyManager = dpm();
        ComponentName admin = adminComponent();

        if (devicePolicyManager == null || !devicePolicyManager.isAdminActive(admin)) {
            call.reject(
                "Device admin not active. Enable Nikloc as a Device Admin " +
                "(Settings > Security > Device admin apps) to use screen lock.");
            return;
        }

        devicePolicyManager.lockNow();
        call.resolve();
    }

    // ---------------------------------------------------------------------
    // Whether Nikloc is an active device administrator.
    // ---------------------------------------------------------------------
    @PluginMethod
    public void isDeviceAdminActive(PluginCall call) {
        DevicePolicyManager devicePolicyManager = dpm();
        ComponentName admin = adminComponent();
        boolean active = devicePolicyManager != null && devicePolicyManager.isAdminActive(admin);

        JSObject ret = new JSObject();
        ret.put("active", active);
        call.resolve(ret);
    }

    // ---------------------------------------------------------------------
    // Open system Device Admin settings so the user can enable Nikloc.
    // ---------------------------------------------------------------------
    @PluginMethod
    public void openDeviceAdminSettings(PluginCall call) {
        // These are constants on DevicePolicyManager (Settings has no such
        // action). The ADD_DEVICE_ADMIN intent opens the system dialog that
        // activates Nikloc with the policies declared in res/xml/device_admin.xml.
        Intent intent = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
        intent.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, adminComponent());
        intent.putExtra(
                DevicePolicyManager.EXTRA_ADD_EXPLANATION,
                "Nikloc uses Device Admin only to lock the screen and enforce a short screen-off timeout.");

        try {
            Activity activity = getActivity();
            if (activity != null) {
                activity.startActivity(intent);
            } else {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            call.resolve();
        } catch (Exception e) {
            // Fall back to the generic device-admin list if the dialog cannot open.
            try {
                Intent fallback = new Intent(android.provider.Settings.ACTION_SECURITY_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                call.resolve();
            } catch (Exception inner) {
                call.reject("Could not open the device admin settings: " + e.getMessage());
            }
        }
    }

    // ---------------------------------------------------------------------
    // Voice enrollment hook. Real speaker verification is performed by your
    // backend/provider; this method is a no-op placeholder the web app may
    // call so the integration point is explicit and future-proof.
    // ---------------------------------------------------------------------
    @PluginMethod
    public void enrollVoice(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("enrolled", false);
        ret.put("reason", "Server-side enrollment must be performed by your voice provider.");
        call.resolve(ret);
    }

    // =====================================================================
    // Silent alarm (max volume, looping, vibration)
    // =====================================================================
    @PluginMethod
    public void startAlarm(PluginCall call) {
        String kind = call.getString("kind", "alarm");
        boolean forceVolume = call.getBoolean("forceMaxVolume", true);
        boolean vibrate = call.getBoolean("vibrate", true);

        boolean started = alarm().start(kind, forceVolume, vibrate);

        JSObject ret = new JSObject();
        ret.put("ok", started);
        ret.put("volumeForced", forceVolume);
        if (alarm().lastError != null) ret.put("warning", alarm().lastError);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopAlarm(PluginCall call) {
        alarm().stop();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void isAlarmPlaying(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("playing", alarm().isRunning());
        call.resolve(ret);
    }

    // =====================================================================
    // Panic sensor (shake / snatch) — power button is NOT interceptable
    // =====================================================================
    @PluginMethod
    public void startPanicDetection(PluginCall call) {
        Double thr = call.getDouble("threshold", (double) 18f);
        Integer cooldown = call.getInt("cooldownMs", 8000);

        if (panicSensor == null) {
            panicSensor = new PanicSensor(
                    getContext(),
                    source -> {
                        JSObject data = new JSObject();
                        data.put("source", source);
                        data.put("at", System.currentTimeMillis());
                        notifyListeners("panicTriggered", data);
                    },
                    thr == null ? 18f : thr.floatValue(),
                    cooldown == null ? 8000L : cooldown.longValue());
        }

        boolean ok = panicSensor.start();
        JSObject ret = new JSObject();
        ret.put("ok", ok);
        ret.put("sensorAvailable", ok);
        ret.put("note", ok
                ? "Shake 3 times to trigger the panic alert."
                : "No accelerometer on this device.");
        call.resolve(ret);
    }

    @PluginMethod
    public void stopPanicDetection(PluginCall call) {
        if (panicSensor != null) panicSensor.stop();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    // =====================================================================
    // Emergency SMS (numbers come from NATIVE prefs, never from the page)
    // =====================================================================
    @PluginMethod
    public void configureEmergencyContacts(PluginCall call) {
        Boolean armed = call.getBoolean("armed");
        String numbers = call.getString("numbers", "");

        if (armed != null) NiklocSmsReceiver.setArmed(getContext(), armed);
        if (numbers != null) NiklocSmsReceiver.setContacts(getContext(), numbers);

        JSObject ret = new JSObject();
        ret.put("armed", NiklocSmsReceiver.isArmed(getContext()));
        ret.put("smsPermission", getPermissionState("sms").toString());
        call.resolve(ret);
    }

    @PluginMethod
    public void sendEmergencySms(PluginCall call) {
        if (getPermissionState("sms") != PermissionState.GRANTED) {
            requestPermissionForAlias("sms", call, "smsPermissionCallback");
            return;
        }
        doSendEmergencySms(call);
    }

    @PermissionCallback
    private void smsPermissionCallback(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) {
            doSendEmergencySms(call);
        } else {
            call.reject("SMS permission denied. Configure an alert endpoint instead.",
                    "PERMISSION_DENIED");
        }
    }

    private void doSendEmergencySms(PluginCall call) {
        if (!NiklocSmsReceiver.isArmed(getContext())) {
            call.reject("Emergency messaging is not armed.", "NOT_ARMED");
            return;
        }

        final PluginCall savedCall = call;
        final String message = call.getString("message", "Nikloc emergency alert.");
        final String kind = call.getString("kind", "distress");

        NiklocSmsReceiver.pendingSink = (ok, detail) -> {
            JSObject ret = new JSObject();
            ret.put("ok", ok);
            ret.put("detail", detail);
            if (ok) savedCall.resolve(ret);
            else savedCall.reject(detail, "SMS_FAILED");
        };

        try {
            Intent intent = new Intent(getContext(), NiklocSmsReceiver.class);
            intent.setAction(NiklocSmsReceiver.ACTION_SEND_SOS);
            intent.putExtra(NiklocSmsReceiver.EXTRA_KIND, kind);
            intent.putExtra(NiklocSmsReceiver.EXTRA_MESSAGE, message);
            getContext().sendBroadcast(intent);
        } catch (Exception e) {
            NiklocSmsReceiver.pendingSink = null;
            call.reject("Could not start SMS send: " + e.getMessage());
        }
    }

    // =====================================================================
    // Lock-screen hardening — drive the host Activity's native UI state.
    //
    //   setLockedState({ locked: true })
    //       -> the host Activity swallows Back/back-gesture, hides the system
    //          bars (best-effort shade block), and enters lock-task mode when
    //          Nikloc is allowlisted (Device Owner).
    //   setLockedState({ locked: false }) restores everything.
    //
    // WebView JS cannot intercept the system Back button or the notification
    // shade; this is the one path that can.
    // =====================================================================
    @PluginMethod
    public void setLockedState(final PluginCall call) {
        final boolean locked = Boolean.TRUE.equals(call.getBoolean("locked", false));
        final boolean hardLock = Boolean.TRUE.equals(call.getBoolean("hardLock", false));
        final Activity activity = getActivity();
        if (activity == null) {
            // Nothing to harden: resolve so callers do not log a spurious error.
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("reason", "NO_ACTIVITY");
            call.resolve(ret);
            return;
        }
        try {
            if (activity instanceof LockUiHost) {
                activity.runOnUiThread(() -> {
                    try {
                        ((LockUiHost) activity).setLockedUi(locked, hardLock);
                        JSObject ret = new JSObject();
                        ret.put("ok", true);
                        ret.put("locked", locked);
                        ret.put("lockTaskAllowed", isLockTaskPermitted());
                        call.resolve(ret);
                    } catch (Throwable t) {
                        call.reject("Could not apply lock state: " + t.getMessage(), "LOCK_UI_ERROR");
                    }
                });
            } else {
                JSObject ret = new JSObject();
                ret.put("ok", false);
                ret.put("reason", "HOST_UNSUPPORTED");
                call.resolve(ret);
            }
        } catch (Throwable t) {
            call.reject("Could not apply lock state: " + t.getMessage(), "LOCK_UI_ERROR");
        }
    }

    /** True when lock-task mode is allowlisted (Device Owner / screen pinning). */
    private boolean isLockTaskPermitted() {
        try {
            DevicePolicyManager manager = dpm();
            return manager != null && manager.isLockTaskPermitted(getContext().getPackageName());
        } catch (Throwable t) {
            return false;
        }
    }

    /** True when Nikloc is the Device Owner (needed for real kiosk-style lock task). */
    private boolean isDeviceOwner() {
        try {
            DevicePolicyManager manager = dpm();
            return manager != null && manager.isDeviceOwnerApp(getContext().getPackageName());
        } catch (Throwable t) {
            return false;
        }
    }

    // =====================================================================
    // Security / lock-screen posture (Power-Off & network protection)
    // =====================================================================
    @PluginMethod
    public void getSecurityPosture(PluginCall call) {
        JSObject ret = new JSObject();

        // Device credential (PIN/pattern/password) configured on the DEVICE.
        KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        boolean secure = km != null && km.isDeviceSecure();

        // Nikloc as device admin (needed for lockNow + policy queries).
        DevicePolicyManager dpm = dpm();
        boolean admin = dpm != null && dpm.isAdminActive(adminComponent());

        // Whether the OEM exposes a power-key shortcut for any app.
        boolean powerShortcut = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N;

        ret.put("deviceSecure", secure);
        ret.put("deviceAdminActive", admin);
        ret.put("deviceOwner", isDeviceOwner());
        ret.put("powerKeyShortcutSupported", powerShortcut);
        ret.put("canBlockPowerMenu", false); // no public Android API (see README)
        ret.put("canBlockBackButton", true); // native OnBackPressedDispatcher, while locked
        ret.put("canBlockNotificationShade", isLockTaskPermitted());
        ret.put("note",
                "While Nikloc's lock screen is showing, the Back button/gesture is blocked and the "
                + "system bars are hidden (immersive). Android only lets an app block the notification "
                + "shade completely in lock-task mode, which requires Device Owner provisioning "
                + "(adb shell dpm set-device-owner). The power menu cannot be blocked by any app.");
        call.resolve(ret);
    }

    /**
     * Best-effort "require authentication before the device is usable again".
     * Sets the maximum screen-off timeout so the device locks quickly.
     * Requires device admin.
     */
    @PluginMethod
    public void enforceQuickLock(PluginCall call) {
        DevicePolicyManager dpm = dpm();
        if (dpm == null || !dpm.isAdminActive(adminComponent())) {
            call.reject("Device Admin must be enabled first.", "NOT_ADMIN");
            return;
        }
        Integer seconds = call.getInt("timeoutSeconds", 15);
        try {
            dpm.setMaximumTimeToLock(adminComponent(), Math.max(0, seconds == null ? 15 : seconds) * 1000L);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("timeoutSeconds", seconds);
            call.resolve(ret);
        } catch (SecurityException se) {
            call.reject("Device policy rejected the change: " + se.getMessage(), "POLICY_DENIED");
        }
    }

    /** Open the system's app-details screen so the user can grant a permission. */
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Could not open app settings: " + e.getMessage());
        }
    }

    // =====================================================================
    // Fake call — brings the app to the front over the lockscreen so the
    // in-app incoming-call screen is what a bystander sees.
    // =====================================================================
    @PluginMethod
    public void showFakeCallOverlay(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active activity.", "NO_ACTIVITY");
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                activity.setShowWhenLocked(true);
                activity.setTurnScreenOn(true);
            }
            Intent intent = new Intent(getContext(), activity.getClass());
            intent.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("ok", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not show fake call: " + e.getMessage());
        }
    }

    // =====================================================================
    // In-app APK update
    // ---------------------------------------------------------------------
    // The web layer owns the version manifest fetch (it has fetch + timeouts);
    // these methods do everything that needs the Android side:
    //   getAppVersionInfo  - installed versionName / versionCode
    //   getUpdateInfo      - install-permission state + cache directory stats
    //   canInstallUpdates  - canRequestPackageInstalls() (Android 8+)
    //   openInstallPermissionSettings - system "Install unknown apps" screen
    //   downloadUpdate     - https APK -> cacheDir/updates/update.apk
    //   installUpdate      - FileProvider URI -> package installer
    //   cancelUpdate       - abort a download
    //   cleanupUpdateCache - delete leftover APKs (also runs on startup)
    // =====================================================================

    @PluginMethod
    public void getAppVersionInfo(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Context ctx = getContext();
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            ret.put("versionName", info.versionName);
            ret.put("versionCode", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode()
                    : info.versionCode);
            ret.put("packageName", ctx.getPackageName());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read the installed version: " + e.getMessage());
        }
    }

    @PluginMethod
    public void canInstallUpdates(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", canInstallPackages());
        ret.put("requiresPermission", requiresInstallPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void getUpdateInfo(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Context ctx = getContext();
            PackageInfo info = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            ret.put("versionName", info.versionName);
            ret.put("versionCode", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode()
                    : info.versionCode);
            ret.put("packageName", ctx.getPackageName());
        } catch (Exception e) {
            ret.put("versionName", null);
            ret.put("versionCode", -1);
        }
        ret.put("canInstall", canInstallPackages());
        ret.put("requiresInstallPermission", requiresInstallPermission());
        ret.put("cachedBytes", updater().directorySize());
        ret.put("cacheDir", updater().updatesDir().getAbsolutePath());
        ret.put("cachedFileExists", updater().apkFile().exists());
        call.resolve(ret);
    }

    @PluginMethod
    public void openInstallPermissionSettings(PluginCall call) {
        if (!requiresInstallPermission()) {
            // Nothing to grant before Android 8.0.
            JSObject ret = new JSObject();
            ret.put("opened", false);
            ret.put("alreadyAllowed", true);
            call.resolve(ret);
            return;
        }
        try {
            Intent intent = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);

            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not open the Install unknown apps settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("Missing required option: url", "NO_URL");
            return;
        }

        // Install permission is not needed to DOWNLOAD; we check it before
        // installing. Asking early would interrupt a download with a settings
        // detour, so the web layer asks right before installUpdate().
        final PluginCall savedCall = call;

        getBridge().execute(() -> {
            try {
                final NiklocUpdater u = updater();
                final long[] lastEmit = {0L};
                File apk = u.download(url, (bytes, total, percent) -> {
                    // Throttle to ~10 updates/second; progress floods otherwise.
                    long now = System.currentTimeMillis();
                    if (now - lastEmit[0] < 100 && percent < 100) return;
                    lastEmit[0] = now;
                    JSObject data = new JSObject();
                    data.put("bytes", bytes);
                    data.put("total", total);
                    data.put("percent", percent);
                    notifyListeners("updateProgress", data);
                });

                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("path", apk.getAbsolutePath());
                ret.put("bytes", apk.length());
                savedCall.resolve(ret);
            } catch (Exception e) {
                JSObject data = new JSObject();
                data.put("message", e.getMessage());
                notifyListeners("updateFailed", data);
                savedCall.reject("Download failed: " + e.getMessage(), "DOWNLOAD_FAILED");
            }
        });
    }

    @PluginMethod
    public void cancelUpdate(PluginCall call) {
        updater().cancel();
        updater().cleanup();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        if (!canInstallPackages()) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("code", "INSTALL_PERMISSION_REQUIRED");
            ret.put("requiresInstallPermission", true);
            call.resolve(ret);
            return;
        }
        doInstall(call);
    }

    private void doInstall(PluginCall call) {
        File apk = updater().apkFile();
        if (!apk.exists() || apk.length() <= 0) {
            call.reject("No downloaded APK to install. Download it again.", "NO_APK");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active activity to launch the installer.", "NO_ACTIVITY");
            return;
        }

        try {
            // FileProvider: the installer is a different process and cannot read
            // our private cache directly. The authority must match the one the
            // manifest declares (${applicationId}.fileprovider).
            Uri uri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    apk);

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            // Do not register the installer as the default handler for apk files.
            intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);

            activity.startActivity(intent);

            JSObject ret = new JSObject();
            ret.put("ok", true);
            ret.put("uri", uri.toString());
            ret.put("bytes", apk.length());
            call.resolve(ret);
        } catch (android.content.ActivityNotFoundException e) {
            updater().cleanup();
            call.reject("No package installer available on this device.", "NO_INSTALLER");
        } catch (Exception e) {
            updater().cleanup();
            call.reject("Could not launch the installer: " + e.getMessage(), "INSTALL_FAILED");
        }
    }

    /** Called by the web layer after the user returns from the settings screen. */
    @PluginMethod
    public void resumeInstall(PluginCall call) {
        if (!canInstallPackages()) {
            call.reject("Install permission is still not granted.", "INSTALL_PERMISSION_REQUIRED");
            return;
        }
        doInstall(call);
    }

    @PluginMethod
    public void cleanupUpdateCache(PluginCall call) {
        int removed = updater().cleanup();
        JSObject ret = new JSObject();
        ret.put("removed", removed);
        ret.put("ok", true);
        call.resolve(ret);
    }

    // ---- install-permission helpers --------------------------------------
    private boolean requiresInstallPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O;
    }

    private boolean canInstallPackages() {
        if (!requiresInstallPermission()) return true;
        try {
            return getContext().getPackageManager().canRequestPackageInstalls();
        } catch (Exception e) {
            return false;
        }
    }

    // =====================================================================
    // Speech recognition (voice commands) — WebView has no Web Speech API on
    // Android, so the native plugin reproduces it with SpeechRecognizer.
    // Mirrors the web contract: { transcript, confidence, isFinal }.
    // =====================================================================
    private SpeechRecognizer recognizer;
    private PluginCall pendingSpeechCall;

    // ---- Silent alarm / panic sensor (lazily created) --------------------
    private NiklocAlarmPlayer alarmPlayer;
    private PanicSensor panicSensor;

    // ---- APK updater ----------------------------------------------------
    private NiklocUpdater updater;

    /**
     * Runs as soon as the bridge loads the plugin, i.e. on every app start.
     * A freshly installed app therefore always starts with an empty update
     * cache, and a crashed/interrupted download is cleaned up next launch.
     */
    @Override
    public void load() {
        try {
            updater().cleanup();
        } catch (Exception e) {
            android.util.Log.w("Nikloc", "update cache cleanup failed", e);
        }
    }

    private NiklocUpdater updater() {
        if (updater == null) updater = new NiklocUpdater(getContext());
        return updater;
    }

    private NiklocAlarmPlayer alarm() {
        if (alarmPlayer == null) alarmPlayer = new NiklocAlarmPlayer(getContext());
        return alarmPlayer;
    }

    @PluginMethod
    public void startSpeechRecognition(PluginCall call) {
        if (!isMicrophonePermissionGranted()) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        beginRecognition(call);
    }

    /** Permission alias callback (see @Permission / @PermissionCallback). */
    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (isMicrophonePermissionGranted()) {
            beginRecognition(call);
        } else {
            call.reject("Microphone permission denied.", "PERMISSION_DENIED");
        }
    }

    private boolean isMicrophonePermissionGranted() {
        return getPermissionState("microphone") == PermissionState.GRANTED;
    }

    private void beginRecognition(PluginCall call) {
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
            call.reject(
                "Speech recognition is not available. Install/enable Google app " +
                "(speech services) on this device, or configure a voice provider.",
                "NO_RECOGNIZER");
            return;
        }

        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("No active activity.", "NO_ACTIVITY");
            return;
        }

        // An empty/blank language makes RecognizerIntent fail, so default it.
        String requestedLang = call.getString("lang");
        final String lang = (requestedLang == null || requestedLang.trim().isEmpty())
                ? "en-US"
                : requestedLang.trim();
        Integer requestedMax = call.getInt("maxResults", 1);
        final int maxResults = Math.max(1, requestedMax == null ? 1 : requestedMax);
        pendingSpeechCall = call;

        activity.runOnUiThread(() -> {
            try {
                if (recognizer != null) {
                    recognizer.destroy();
                    recognizer = null;
                }
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                recognizer.setRecognitionListener(new RecognitionListener() {
                    private void resolveWith(Bundle results, boolean isFinal) {
                        PluginCall c = pendingSpeechCall;
                        if (c == null) return;
                        pendingSpeechCall = null;
                        JSObject ret = new JSObject();
                        StringBuilder text = new StringBuilder();
                        float best = 0f;
                        if (results != null) {
                            java.util.ArrayList<String> matches =
                                    results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                            if (matches != null) {
                                for (int i = 0; i < matches.size() && i < maxResults; i++) {
                                    if (i > 0) text.append(' ');
                                    text.append(matches.get(i));
                                }
                            }
                            float[] conf = results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES);
                            if (conf != null && conf.length > 0) best = conf[0];
                        }
                        ret.put("transcript", text.toString());
                        ret.put("confidence", best);
                        ret.put("isFinal", isFinal);
                        c.resolve(ret);
                    }

                    @Override public void onReadyForSpeech(Bundle params) {}
                    @Override public void onBeginningOfSpeech() {}
                    @Override public void onRmsChanged(float rmsdB) {}
                    @Override public void onBufferReceived(byte[] buffer) {}
                    @Override public void onEndOfSpeech() {}

                    @Override
                    public void onError(int error) {
                        PluginCall c = pendingSpeechCall;
                        if (c == null) return;
                        pendingSpeechCall = null;
                        String msg;
                        switch (error) {
                            case SpeechRecognizer.ERROR_NO_MATCH:
                            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                                msg = "NO_MATCH"; break;
                            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                                msg = "PERMISSION_DENIED"; break;
                            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                                msg = "RECOGNIZER_BUSY"; break;
                            case SpeechRecognizer.ERROR_NETWORK:
                            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
                                msg = "NETWORK"; break;
                            default:
                                msg = "RECOGNITION_ERROR_" + error;
                        }
                        c.reject(msg, String.valueOf(error));
                    }

                    @Override
                    public void onResults(Bundle results) {
                        resolveWith(results, true);
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {
                        JSObject ret = new JSObject();
                        java.util.ArrayList<String> matches =
                                partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                        String text = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
                        ret.put("text", text);
                        notifyListeners("speechPartial", ret);
                    }

                    @Override
                    public void onEvent(int eventType, Bundle params) {}
                });

                Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                        RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang);
                intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, Math.max(1, maxResults));
                intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                recognizer.startListening(intent);
            } catch (SecurityException se) {
                pendingSpeechCall = null;
                call.reject("Microphone permission required for speech recognition.",
                        "PERMISSION_DENIED");
            } catch (Exception e) {
                pendingSpeechCall = null;
                call.reject("Speech recognition failed: " + e.getMessage(), "RECOGNITION_ERROR");
            }
        });
    }

    @PluginMethod
    public void stopSpeechRecognition(PluginCall call) {
        try {
            if (recognizer != null) {
                recognizer.stopListening();
                recognizer.destroy();
                recognizer = null;
            }
            if (pendingSpeechCall != null) {
                pendingSpeechCall.reject("Speech recognition stopped.", "STOPPED");
                pendingSpeechCall = null;
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("Failed to stop recognition: " + e.getMessage());
        }
    }

    @Override
    protected void handleOnDestroy() {
        try {
            if (recognizer != null) {
                recognizer.destroy();
                recognizer = null;
            }
        } catch (Exception ignored) {}
        try {
            if (panicSensor != null) {
                panicSensor.stop();
                panicSensor = null;
            }
        } catch (Exception ignored) {}
        try {
            if (alarmPlayer != null) {
                alarmPlayer.stop();
                alarmPlayer = null;
            }
        } catch (Exception ignored) {}
        try {
            // Never leave an update payload behind when the plugin goes away.
            if (updater != null) updater.cleanup();
        } catch (Exception ignored) {}
        super.handleOnDestroy();
    }
}
