package com.jrm.tms;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.concurrent.Executors;
import org.json.JSONObject;

// Registra el token de Firebase del teléfono en el servidor (native_push_register) con la credencial del dispositivo,
// para que la alerta de «ruta sin señal» le llegue aunque la app esté cerrada. Sin google-services.json en el APK
// Firebase no existe y esto no hace nada.
final class PushRegistrar {
    private static final String PREFS = "jrm_push";

    private PushRegistrar() { }

    /** Pide el token a Firebase y lo registra si cambió (token o credencial). Seguro de llamar muchas veces. */
    static void sync(Context context) {
        final Context app = context.getApplicationContext();
        try {
            com.google.firebase.messaging.FirebaseMessaging.getInstance().getToken()
                .addOnSuccessListener(token -> register(app, token));
        } catch (RuntimeException | LinkageError ignored) {
            // Firebase no configurado en este APK
        }
    }

    static void register(Context context, String pushToken) {
        if (pushToken == null || pushToken.length() < 20) return;
        final Context app = context.getApplicationContext();
        Executors.newSingleThreadExecutor().execute(() -> {
            TrackingConfig config = TrackingConfig.load(app);
            SharedPreferences prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            prefs.edit().putString("token", pushToken).apply();
            if (!config.canSync()) return; // se registra cuando la web entregue la credencial (registerPush / inicio de ruta)
            String done = pushToken + "|" + config.deviceToken;
            if (done.equals(prefs.getString("registered", null))) return;
            try {
                JSONObject body = new JSONObject();
                body.put("p_token", config.deviceToken);
                body.put("p_push", pushToken);
                NativeSync.Response response = NativeSync.http().post(
                    config.supabaseUrl.replaceAll("/+$", "") + "/rest/v1/rpc/native_push_register", config.anonKey, body.toString());
                if (response.status >= 200 && response.status < 300 && new JSONObject(response.body).optBoolean("success", false)) {
                    prefs.edit().putString("registered", done).apply();
                }
            } catch (Exception ignored) {
                // Sin red: se reintenta en el próximo inicio de ruta o apertura de la app
            }
        });
    }
}
