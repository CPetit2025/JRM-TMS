package com.jrm.tms;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import androidx.core.content.ContextCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

// Push del servidor JRM (onprem\alertas-gps\enviar-push.mjs). Llega como mensaje de datos de prioridad alta: Android
// despierta la app aunque esté cerrada o en reposo (no si el usuario la detuvo a la fuerza), y eso permite reanudar
// el servicio de ruta en primer plano sin que el conductor toque nada.
public class JrmPushService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        PushRegistrar.register(this, token);
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        if (!"gps_alert".equals(data.get("type"))) return;
        boolean resumed = false;
        TrackingConfig config = TrackingConfig.load(this);
        if (config.resumable(System.currentTimeMillis())
            && ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            try {
                ContextCompat.startForegroundService(this, new Intent(this, RouteTrackingService.class));
                resumed = true;
            } catch (RuntimeException ignored) { }
        }
        String title = data.get("title") != null ? data.get("title") : "JRM · Tu ruta no se está enviando";
        String body = data.get("body") != null ? data.get("body") : "Abre la app JRM para reactivar el envío de tu ubicación.";
        if (resumed && SignalAlert.locationOn(this)) {
            body = body + " Intentamos reactivarla; si no se reanuda, abre la app.";
        }
        SignalAlert.show(this, title, body);
    }
}
