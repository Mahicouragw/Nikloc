package com.nikloc.plugin;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;

/**
 * Shake / snatch detector built on the accelerometer.
 *
 * Why shake and not "power button pressed 5x"?
 *   Android gives third-party apps no API to observe power-button presses. A
 *   power-key shortcut only works if the OEM exposes it (most do not), and an
 *   AccessibilityService cannot intercept the power menu either. A shake (or a
 *   sudden snatch) IS observable through the accelerometer, so that is what we
 *   implement here. See README "Platform limits" for the full explanation.
 *
 * Detection: when the magnitude of linear acceleration exceeds {@code threshold}
 * m/s^2 we accumulate a "hit"; {@code hitsRequired} hits inside
 * {@code windowMs} trigger the callback, then a cooldown prevents repeats.
 */
public class PanicSensor implements SensorEventListener {

    public interface Listener {
        void onPanicTriggered(String source);
    }

    private final Context context;
    private final Listener listener;
    private final float threshold;
    private final int hitsRequired;
    private final long windowMs;
    private final long cooldownMs;

    private SensorManager sensorManager;
    private Sensor accelerometer;
    private boolean running = false;

    private int hitCount = 0;
    private long firstHitAt = 0L;
    private long lastTriggerAt = 0L;

    public PanicSensor(Context context, Listener listener, float threshold, long cooldownMs) {
        this.context = context;
        this.listener = listener;
        this.threshold = Math.max(8f, threshold);
        this.hitsRequired = 3;
        this.windowMs = 2500L;
        this.cooldownMs = Math.max(2000L, cooldownMs);
    }

    public boolean start() {
        if (running) return true;
        sensorManager = (SensorManager) context.getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager == null) return false;
        accelerometer = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        if (accelerometer == null) return false;
        running = sensorManager.registerListener(this, accelerometer, SensorManager.SENSOR_DELAY_GAME);
        return running;
    }

    public void stop() {
        if (sensorManager != null) {
            sensorManager.unregisterListener(this);
        }
        running = false;
        hitCount = 0;
    }

    public boolean isRunning() {
        return running;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event.sensor.getType() != Sensor.TYPE_ACCELEROMETER) return;

        float x = event.values[0];
        float y = event.values[1];
        float z = event.values[2];

        // Remove gravity so a phone lying still reads ~0.
        float gravity = SensorManager.GRAVITY_EARTH;
        double magnitude = Math.sqrt((x * x + y * y + z * z)) - gravity;

        if (Math.abs(magnitude) < threshold) return;

        long now = System.currentTimeMillis();
        if (now - lastTriggerAt < cooldownMs) return;

        if (hitCount == 0 || now - firstHitAt > windowMs) {
            hitCount = 1;
            firstHitAt = now;
            return;
        }

        hitCount++;
        if (hitCount >= hitsRequired) {
            hitCount = 0;
            lastTriggerAt = now;
            if (listener != null) listener.onPanicTriggered("shake");
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // no-op
    }
}
