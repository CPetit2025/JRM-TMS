package com.jrm.tms;

import android.Manifest;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.SystemClock;
import androidx.core.content.ContextCompat;

// Reanuda el seguimiento de una ruta en curso tras reiniciar el teléfono, actualizar el APK o si Android cerró el
// servicio (alarma vigía). El servicio toma la ruta
// y la credencial guardadas; una ruta guardada hace demasiado tiempo no se reanuda (pudo cerrarse con el teléfono apagado).
// Si no logra reanudarla (permiso de ubicación quitado, Android negó el inicio) avisa al conductor con sonido, como
// mucho cada 30 min, y deja la alarma armada para volver a intentar aunque el servicio no exista.
public class BootReceiver extends BroadcastReceiver {
    static final long RETRY_MS = 15L * 60 * 1000;
    static final long ALERT_EVERY_MS = 30L * 60 * 1000;

    @Override public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
            && !RouteTrackingService.ACTION_WATCHDOG.equals(action)) return;
        if (Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) PushRegistrar.sync(context);
        if (!TrackingConfig.load(context).resumable(System.currentTimeMillis())) return;
        // Si el servicio arranca, su vigía pospone esta alarma cada minuto; si no, vuelve a sonar en 15 min
        scheduleRetry(context);
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            alert(context, "Se quitó el permiso de ubicación a la app JRM. Ábrela y permite la ubicación «Todo el tiempo».");
            return;
        }
        try {
            ContextCompat.startForegroundService(context, new Intent(context, RouteTrackingService.class));
        } catch (RuntimeException ignored) {
            // Android negó el inicio en segundo plano: el conductor debe abrir el app
            alert(context, "Tu ruta dejó de enviar ubicación. Abre la app JRM para reactivarla.");
        }
    }

    static void scheduleRetry(Context context) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        Intent wake = new Intent(context, BootReceiver.class).setAction(RouteTrackingService.ACTION_WATCHDOG);
        PendingIntent pending = PendingIntent.getBroadcast(context, 0, wake, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + RETRY_MS, pending);
    }

    private static void alert(Context context, String text) {
        android.content.SharedPreferences prefs = context.getSharedPreferences(TrackingConfig.PREFS, Context.MODE_PRIVATE);
        long now = System.currentTimeMillis();
        if (now - prefs.getLong("watchdog_alert_at", 0) < ALERT_EVERY_MS) return;
        prefs.edit().putLong("watchdog_alert_at", now).apply();
        SignalAlert.show(context, "JRM · Tu ruta no se está enviando", text);
    }
}
