package com.nikloc.app;

import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.os.Build;
import android.os.Bundle;

import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;
import com.nikloc.plugin.LockUiHost;
import com.nikloc.plugin.NiklocDeviceAdminReceiver;

/**
 * Nikloc host activity.
 *
 * Adds the native hardening that a WebView cannot do on its own while the
 * in-app lock screen (PIN / pattern / biometric / voice / face) is up:
 *
 *   * Back button / back gesture / TalkBack "back" is swallowed — including
 *     predictive back — until the plugin reports the app is unlocked again.
 *   * The system bars are hidden (immersive sticky) so the notification shade
 *     and quick-settings panel are not reachable by a swipe.
 *   * If Nikloc is provisioned as Device Owner (lock-task allowlisted), the
 *     activity enters lock-task mode, which is what makes the shade block
 *     system-enforced. Without Device Owner Android gives no API for that;
 *     see README "Platform limits".
 *
 * The plugin calls setLockedUi() whenever its lock screen shows or hides.
 */
public class MainActivity extends BridgeActivity implements LockUiHost {

    private boolean lockedUi = false;
    private OnBackPressedCallback backBlockCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Registered with the AndroidX dispatcher: covers the hardware/gesture
        // back button and predictive back, and is the same dispatch path the
        // accessibility "back" action uses. Only enabled while locked.
        backBlockCallback = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                // Deliberately do nothing while the Nikloc lock screen is up.
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backBlockCallback);
    }

    @Override
    public void setLockedUi(boolean locked) {
        setLockedUi(locked, false);
    }

    @Override
    public void setLockedUi(boolean locked, boolean hardLock) {
        if (getWindow() == null) return;
        runOnUiThread(() -> applyLockedUi(locked, hardLock));
    }

    @Override
    public void exitLockTaskThen(Runnable then) {
        runOnUiThread(() -> {
            try {
                applyLockedUi(false, false);
            } catch (Exception ignored) {
            }
            if (then != null) then.run();
        });
    }

    @Override
    public boolean isLockedUi() {
        return lockedUi;
    }

    private void applyLockedUi(boolean locked, boolean hardLock) {
        lockedUi = locked;
        if (backBlockCallback != null) {
            backBlockCallback.setEnabled(locked);
        }

        if (locked) {
            hideSystemBars();
            // Real lock-task mode needs Device Owner (or an allowlisting DPC).
            // With the opt-in "hard lock" setting we also try screen pinning,
            // which the OS gates behind a one-time confirmation dialog and
            // which the user can always leave (Back+Overview hold). That is
            // the only way a non-owner app can block the notification shade.
            enterLockTaskIfPermitted(hardLock);
        } else {
            showSystemBars();
            exitLockTaskIfActive();
        }
    }

    private void hideSystemBars() {
        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } catch (Exception ignored) {
        }
    }

    private void showSystemBars() {
        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
            controller.show(WindowInsetsCompat.Type.systemBars());
        } catch (Exception ignored) {
        }
    }

    /**
     * True lock-task mode is possible when Nikloc is allowlisted (Device Owner
     * provisioning, or the user manually pinned the app in Recents).
     */
    private boolean isLockTaskAllowed() {
        try {
            DevicePolicyManager dpm =
                    (DevicePolicyManager) getSystemService(DEVICE_POLICY_SERVICE);
            return dpm != null && dpm.isLockTaskPermitted(getPackageName());
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * When Nikloc is the Device Owner it can allowlist itself and switch off
     * every lock-task system UI feature (home, overview, notifications, even
     * the power menu is restricted). That is the only way an app can make the
     * notification shade unreachable — see README "Platform limits".
     */
    private void prepareDeviceOwnerKiosk() {
        try {
            DevicePolicyManager dpm =
                    (DevicePolicyManager) getSystemService(DEVICE_POLICY_SERVICE);
            if (dpm == null || !dpm.isDeviceOwnerApp(getPackageName())) return;
            ComponentName admin = new ComponentName(this, NiklocDeviceAdminReceiver.class);
            if (!dpm.isAdminActive(admin)) return;
            dpm.setLockTaskPackages(admin, new String[] { getPackageName() });
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE);
            }
        } catch (Exception ignored) {
        }
    }

    private void enterLockTaskIfPermitted(boolean hardLock) {
        if (!isLockTaskAllowed()) {
            prepareDeviceOwnerKiosk();
        }
        boolean permitted = isLockTaskAllowed();
        if (!permitted && !hardLock) return;
        if (isInLockTask()) return;
        try {
            startLockTask();
        } catch (Exception ignored) {
        }
    }

    private boolean isInLockTask() {
        try {
            android.app.ActivityManager am =
                    (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
            return am != null && am.getLockTaskModeState() != android.app.ActivityManager.LOCK_TASK_MODE_NONE;
        } catch (Exception e) {
            return false;
        }
    }

    private void exitLockTaskIfActive() {
        if (!isInLockTask()) return;
        try {
            stopLockTask();
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && lockedUi) {
            hideSystemBars();
        }
    }
}
