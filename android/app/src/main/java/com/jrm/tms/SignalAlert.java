package com.jrm.tms;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.location.LocationManager;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.location.LocationManagerCompat;

// Aviso con sonido y vibración «JRM · Tu ruta no se está enviando», fuera del servicio de ruta: lo usan el vigía
// (cuando no logra reanudar la ruta) y el push del servidor (alerta de 30 min sin señal). Mismo canal que el servicio.
final class SignalAlert {
    static final String CHANNEL_ID = "jrm_signal_alerts";
    static final int ID = 3103;
    private static final long[] VIBRATION = { 0, 400, 200, 400, 200, 800 };

    private SignalAlert() { }

    static boolean locationOn(Context context) {
        LocationManager manager = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
        return manager == null || LocationManagerCompat.isLocationEnabled(manager);
    }

    /** Si la ubicación está apagada, el aviso lo dice y al tocarlo abre el interruptor de ubicación. */
    static void show(Context context, String title, String text) {
        NotificationManager notifications = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (notifications == null) return;
        boolean locationOn = locationOn(context);
        if (!locationOn) text = "Ubicación apagada: tócame y actívala para que tu ruta se registre.";
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Alertas de señal JRM", NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(true);
            channel.setVibrationPattern(VIBRATION);
            notifications.createNotificationChannel(channel);
        }
        Intent open = locationOn ? new Intent(context, MainActivity.class) : new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent tap = PendingIntent.getActivity(context, 2, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        try {
            notifications.notify(ID, new NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_notify_error)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setVibrate(VIBRATION)
                .setDefaults(NotificationCompat.DEFAULT_SOUND)
                .setAutoCancel(true).setContentIntent(tap).build());
        } catch (SecurityException ignored) {
            // Sin permiso de notificaciones (Android 13+): el servidor igual avisa a monitoreo
        }
    }
}
