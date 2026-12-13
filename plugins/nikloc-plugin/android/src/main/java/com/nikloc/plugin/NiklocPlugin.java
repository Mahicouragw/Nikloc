package com.nikloc.plugin;

import android.app.Activity;
import android.app.KeyguardManager;
import android.app.admin.DevicePolicyManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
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
        BiometricManager bm = BiometricManager.from(getContext());
        int result = bm.canAuthenticate(
                BiometricManager.Authenticators.BIOMETRIC_WEAK
                        | BiometricManager.Authenticators.DEVICE_CREDENTIAL);

        boolean available = result == BiometricManager.BIOMETRIC_SUCCESS;
        JSObject ret = new JSObject();
        ret.put("isAvailable", available);
        ret.put("reason", available ? "" : reasonFor(result));
        ret.put("strongBiometry", true);
        ret.put("hasDeviceCredential", hasDeviceCredential());
        ret.put("biometryType", "biometric");
        // Android does not reliably expose face vs fingerprint; report both so
        // the UI can offer them and the OS picks the enrolled modality.
        ret.put("biometryTypes", new Object[] { "fingerprint", "face" });
        call.resolve(ret);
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
    // ---------------------------------------------------------------------
    @PluginMethod
    public void authenticateBiometric(PluginCall call) {
        String reason = call.getString("reason", "Authenticate to continue");
        boolean allowDeviceCredential = call.getBoolean("allowDeviceCredential", true);
        boolean useBiometric = call.getBoolean("useBiometric", true);

        Activity activity = getActivity();
        if (!(activity instanceof FragmentActivity)) {
            call.reject("Biometric prompt requires an AppCompatActivity host.", "NO_ACTIVITY");
            return;
        }
        FragmentActivity fragmentActivity = (FragmentActivity) activity;

        int authenticators;
        if (allowDeviceCredential) {
            authenticators = BiometricManager.Authenticators.BIOMETRIC_WEAK
                    | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
        } else {
            authenticators = BiometricManager.Authenticators.BIOMETRIC_WEAK;
        }

        BiometricPrompt.PromptInfo.Builder infoBuilder = new BiometricPrompt.PromptInfo.Builder()
                .setTitle("Nikloc")
                .setDescription(reason)
                .setAllowedAuthenticators(authenticators);

        if (!allowDeviceCredential) {
            // Without device-credential fallback we must offer a cancel button.
            infoBuilder.setNegativeButtonText("Cancel");
        }

        BiometricPrompt.PromptInfo promptInfo = infoBuilder.build();

        BiometricPrompt prompt = new BiometricPrompt(fragmentActivity,
                ContextCompat.getMainExecutor(getContext()),
                new BiometricPrompt.AuthenticationCallback() {
                    @Override
                    public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                        JSObject ret = new JSObject();
                        ret.put("verified", true);
                        call.resolve(ret);
                    }

                    @Override
                    public void onAuthenticationError(int errorCode, CharSequence errString) {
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
    public void launchApp(PluginCall call) {
        String packageName = call.getString("packageName");
        if (packageName == null || packageName.isEmpty()) {
            call.reject("Missing required option: packageName");
            return;
        }

        PackageManager pm = getContext().getPackageManager();
        Intent launch = pm.getLaunchIntentForPackage(packageName);
        if (launch == null) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "App not installed on this device.");
            call.resolve(ret);
            return;
        }

        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        try {
            getContext().startActivity(launch);
        } catch (ActivityNotFoundException | SecurityException e) {
            JSObject ret = new JSObject();
            ret.put("ok", false);
            ret.put("error", "Could not launch app: " + e.getMessage());
            call.resolve(ret);
            return;
        }

        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("method", "native");
        call.resolve(ret);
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
        Intent intent = new Intent();
        intent.setAction(android.provider.Settings.ACTION_DEVICE_ADMIN_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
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
        ret.put("powerKeyShortcutSupported", powerShortcut);
        ret.put("canBlockPowerMenu", false); // no public Android API (see README)
        ret.put("note",
                "Android does not let apps block the power menu or the quick-settings "
                + "toggles from the lock screen. Nikloc can lock the device and detect "
                + "attempts, but blocking requires an OEM/enterprise MDM policy.");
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
    // Speech recognition (voice commands) — WebView has no Web Speech API on
    // Android, so the native plugin reproduces it with SpeechRecognizer.
    // Mirrors the web contract: { transcript, confidence, isFinal }.
    // =====================================================================
    private SpeechRecognizer recognizer;
    private PluginCall pendingSpeechCall;

    // ---- Silent alarm / panic sensor (lazily created) --------------------
    private NiklocAlarmPlayer alarmPlayer;
    private PanicSensor panicSensor;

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
        super.handleOnDestroy();
    }
}
