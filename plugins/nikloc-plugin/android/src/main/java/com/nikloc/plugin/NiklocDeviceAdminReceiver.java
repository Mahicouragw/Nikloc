package com.nikloc.plugin;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Minimal Device Admin receiver required for DevicePolicyManager.lockNow().
 * Nikloc requests ONLY the "force-lock" policy (see res/xml/device_admin.xml).
 * The user must manually enable Nikloc as a Device Admin in system settings
 * (see NiklocPlugin.openDeviceAdminSettings()).
 */
public class NiklocDeviceAdminReceiver extends DeviceAdminReceiver {

    @Override
    public void onEnabled(Context context, Intent intent) {
        // Device admin enabled — nothing else to do.
    }

    @Override
    public void onDisabled(Context context, Intent intent) {
        // Device admin disabled.
    }
}
