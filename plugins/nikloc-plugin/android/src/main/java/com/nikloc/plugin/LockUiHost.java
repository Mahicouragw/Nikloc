package com.nikloc.plugin;

/**
 * Implemented by the host Activity (MainActivity) so the Nikloc plugin can ask
 * it to apply native lock-screen hardening while Nikloc's own lock screen is
 * visible:
 *
 *   * swallow the system Back button / back gesture (incl. TalkBack back),
 *   * hide the system bars (full-screen immersive) to keep the notification
 *     shade out of reach (best effort — Android only truly enforces this in
 *     lock-task mode, which needs Device Owner),
 *   * enter lock-task mode when the app is allowlisted (Device Owner).
 *
 * The plugin module cannot reference the app module directly, so this small
 * interface is the bridge.
 */
public interface LockUiHost {
    /**
     * Called on the UI thread from the plugin's setLockedState method.
     * @param locked   true while Nikloc's own lock screen is visible
     * @param hardLock opt-in: also enter lock-task / screen-pinning so the
     *                 notification shade is blocked (the OS may ask the user
     *                 to confirm pinning unless Nikloc is Device Owner)
     */
    void setLockedUi(boolean locked, boolean hardLock);

    /**
     * Leave lock-task / screen-pinning (if active) on the UI thread, then run
     * {@code then}. Launching another app is blocked while the task is pinned,
     * so launchApp() goes through this first.
     */
    void exitLockTaskThen(Runnable then);

    boolean isLockedUi();
}
