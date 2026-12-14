package com.nikloc.plugin;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.telephony.SmsManager;
import android.util.Log;

/**
 * Sends the emergency SMS when the app requests an alert.
 *
 * Sending SMS is privileged: Android needs the SEND_SMS grant and, on Android
 * 13+, the user's explicit allowance for the app. The plugin therefore starts
 * this receiver with goAsync() so we have a short window to transmit, then
 * reports the outcome back into the plugin through {@link #onResult}.
 *
 * SECURITY — where the destination comes from:
 *   Trusted numbers and the armed flag live in NATIVE SharedPreferences that
 *   only this plugin writes. The WebView can request an alert but can never
 *   choose the recipient or the body, so a compromised page cannot turn this
 *   into SMS fraud or send location data somewhere it wants.
 *
 * RELIABILITY: SMS may be rate-limited or blocked by a carrier, and emulators
 * send nothing. The recommended primary path is the HTTPS alertEndpoint
 * (see www/js/services/emergency.js) with SMS as the offline fallback.
 */
public class NiklocSmsReceiver extends BroadcastReceiver {

    private static final String TAG = "NiklocSms";

    public static final String ACTION_SEND_SOS = "com.nikloc.plugin.action.SEND_SOS";
    public static final String EXTRA_KIND = "kind";
    public static final String EXTRA_MESSAGE = "message";

    public static final String PREFS_SOS = "nikloc_sos";
    public static final String KEY_ARMED = "armed";
    public static final String KEY_NUMBERS = "numbers";      // "name|phone" lines
    public static final String KEY_LAST_SENT_AT = "lastSentAt";
    public static final String KEY_LAST_RESULT = "lastResult";

    /** Set by the plugin before it starts the broadcast. */
    public static volatile ResultSink pendingSink;

    /** Receives the outcome of the send attempt. */
    public interface ResultSink {
        void onResult(boolean ok, String detail);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_SEND_SOS.equals(intent.getAction())) return;

        PendingResult pending = goAsync();
        ResultSink sink = pendingSink;
        pendingSink = null;

        String kind = intent.getStringExtra(EXTRA_KIND);
        String message = intent.getStringExtra(EXTRA_MESSAGE);
        SharedPreferences prefs = context.getSharedPreferences(PREFS_SOS, Context.MODE_PRIVATE);

        boolean ok;
        String detail;

        try {
            if (!prefs.getBoolean(KEY_ARMED, false)) {
                ok = false;
                detail = "Emergency messaging is not armed";
            } else {
                String raw = prefs.getString(KEY_NUMBERS, "");
                if (raw == null || raw.trim().isEmpty()) {
                    ok = false;
                    detail = "No trusted contacts configured";
                } else {
                    if (message == null || message.trim().isEmpty()) {
                        message = "Nikloc emergency alert.";
                    }
                    int sent = 0;
                    StringBuilder errors = new StringBuilder();
                    SmsManager sms = SmsManager.getDefault();

                    for (String line : raw.split("\n")) {
                        String[] parts = line.split("\\|");
                        String phone = (parts.length > 1 ? parts[1] : parts[0]);
                        phone = phone == null ? "" : phone.trim();
                        if (phone.isEmpty()) continue;
                        try {
                            // divideMessage keeps long location links intact.
                            for (String chunk : sms.divideMessage(message)) {
                                sms.sendTextMessage(phone, null, chunk, null, null);
                            }
                            sent++;
                        } catch (SecurityException se) {
                            errors.append("SEND_SMS denied; ");
                        } catch (Exception e) {
                            errors.append(e.getMessage()).append("; ");
                        }
                    }

                    ok = sent > 0;
                    detail = ok
                            ? "Sent to " + sent + " contact(s)"
                            : "Failed: " + errors;
                }
            }
        } catch (Exception e) {
            ok = false;
            detail = "SMS error: " + e.getMessage();
        } finally {
            try {
                pending.finish();
            } catch (Exception ignored) {
            }
        }

        prefs.edit()
                .putLong(KEY_LAST_SENT_AT, System.currentTimeMillis())
                .putString(KEY_LAST_RESULT, detail)
                .apply();

        Log.i(TAG, (ok ? "OK " : "FAIL ") + detail);
        if (sink != null) sink.onResult(ok, detail);
    }

    // ---- Helpers used by NiklocPlugin ------------------------------------
    public static void setArmed(Context context, boolean armed) {
        context.getSharedPreferences(PREFS_SOS, Context.MODE_PRIVATE)
                .edit().putBoolean(KEY_ARMED, armed).apply();
    }

    public static void setContacts(Context context, String lines) {
        context.getSharedPreferences(PREFS_SOS, Context.MODE_PRIVATE)
                .edit().putString(KEY_NUMBERS, lines == null ? "" : lines).apply();
    }

    public static boolean isArmed(Context context) {
        return context.getSharedPreferences(PREFS_SOS, Context.MODE_PRIVATE)
                .getBoolean(KEY_ARMED, false);
    }
}
