package com.nikloc.plugin;

import android.content.Context;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;

/**
 * Sound + vibration for the silent alarm and the fake call.
 *
 * Volume behaviour (this is the part that actually matters in an emergency):
 *   * Plays the alarm on {@link AudioManager#STREAM_ALARM}, so it is audible even
 *     when the ring/media stream is muted.
 *   * When {@code forceMaxVolume} is set we first check whether the alarm stream
 *     is muted and, if so, raise the volume and unmute — using the permissions
 *     the user grants via Device Admin / "Do Not Disturb access".
 *   * Everything is restored when the alarm stops, so we never leave the phone
 *     stuck at full volume.
 *
 * Honest limit: a normal app cannot change the ringer while the device is in
 * DND *and* the user has denied DND access — Android blocks it. We surface that
 * through {@link #lastError} instead of pretending it worked.
 */
public class NiklocAlarmPlayer {

    private static final String TAG = "NiklocAlarm";

    private final Context context;
    private MediaPlayer player;
    private boolean running = false;
    private int savedVolume = -1;
    private boolean savedMuted = false;
    private int activeStream = AudioManager.STREAM_ALARM;

    public String lastError = null;

    public NiklocAlarmPlayer(Context context) {
        this.context = context;
    }

    public boolean isRunning() {
        return running;
    }

    /**
     * Start looping the alarm/ringtone.
     *
     * @param kind         "alarm" (siren-ish alarm tone) or "ring" (call ringtone)
     * @param forceMaxVolume raise + unmute the alarm stream
     * @param vibrate      vibrate in a repeating pattern
     */
    public boolean start(String kind, boolean forceMaxVolume, boolean vibrate) {
        stop();
        lastError = null;

        AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);

        // A fake *call* should come out of the ring stream (respects the user's
        // ringtone/volume and sounds like a call); the emergency alarm uses the
        // alarm stream so it survives silent/vibrate for media.
        int stream = "ring".equals(kind) ? AudioManager.STREAM_RING : AudioManager.STREAM_ALARM;

        activeStream = stream;

        if (forceMaxVolume && audio != null) {
            try {
                savedVolume = audio.getStreamVolume(stream);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    savedMuted = audio.isStreamMute(stream);
                }
                int max = audio.getStreamMaxVolume(stream);
                // setStreamVolume is allowed; muting is what Android guards. We
                // unmute explicitly when we are permitted to.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    audio.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, 0);
                }
                audio.setStreamVolume(stream, max, 0);
            } catch (SecurityException se) {
                // Do Not Disturb policy can block this; keep going quietly.
                lastError = "Volume locked by Do Not Disturb policy";
                Log.w(TAG, lastError, se);
            }
        }

        Uri uri;
        if ("ring".equals(kind)) {
            uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        } else {
            uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        }

        try {
            player = new MediaPlayer();
            player.setAudioStreamType(stream);
            player.setDataSource(context, uri);
            player.setLooping(true);
            player.prepare();
            player.start();
            running = true;
        } catch (Exception e) {
            lastError = "Could not play sound: " + e.getMessage();
            Log.w(TAG, lastError, e);
            running = false;
        }

        if (vibrate) startVibration();
        return running;
    }

    public void stop() {
        running = false;

        if (player != null) {
            try {
                player.stop();
            } catch (Exception ignored) {
            }
            try {
                player.release();
            } catch (Exception ignored) {
            }
            player = null;
        }

        stopVibration();

        // Restore the user's original volume so we don't leave the phone loud.
        if (savedVolume >= 0) {
            AudioManager audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (audio != null) {
                try {
                    audio.setStreamVolume(activeStream, savedVolume, 0);
                    if (savedMuted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        audio.adjustStreamVolume(
                                activeStream, AudioManager.ADJUST_MUTE, 0);
                    }
                } catch (Exception ignored) {
                }
            }
            savedVolume = -1;
            savedMuted = false;
        }
    }

    // ---- Vibration -------------------------------------------------------
    private Vibrator vibrator() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager vm =
                    (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return vm != null ? vm.getDefaultVibrator() : null;
        }
        return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
    }

    private void startVibration() {
        Vibrator v = vibrator();
        if (v == null || !v.hasVibrator()) return;
        long[] pattern = {0, 600, 400, 600, 400};
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            v.vibrate(VibrationEffect.createWaveform(pattern, 0));
        } else {
            v.vibrate(pattern, 0);
        }
    }

    private void stopVibration() {
        Vibrator v = vibrator();
        if (v != null) v.cancel();
    }
}
