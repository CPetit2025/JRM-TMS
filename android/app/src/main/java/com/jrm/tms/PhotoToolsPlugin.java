package com.jrm.tms;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;

// Reduce una foto en Android cuando el navegador del app no puede (fotos de cámaras de 50+ MP que agotan la memoria
// del WebView). BitmapFactory decodifica ya reducida (inSampleSize), así usa poca memoria; respeta la orientación EXIF.
@CapacitorPlugin(name = "PhotoTools")
public class PhotoToolsPlugin extends Plugin {
    @PluginMethod public void shrink(PluginCall call) {
        String data = call.getString("data");
        int maxSide = Math.max(320, Math.min(4096, call.getInt("maxSide", 1280)));
        int quality = Math.max(40, Math.min(95, call.getInt("quality", 80)));
        if (data == null || data.isEmpty()) { call.reject("Foto vacía"); return; }
        new Thread(() -> {
            try {
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) { call.reject("Formato de foto no compatible"); return; }
                int sample = 1;
                while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2;
                BitmapFactory.Options options = new BitmapFactory.Options();
                options.inSampleSize = sample;
                Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
                if (bitmap == null) { call.reject("No se pudo leer la foto"); return; }
                float ratio = Math.min(1f, (float) maxSide / Math.max(bitmap.getWidth(), bitmap.getHeight()));
                Matrix matrix = new Matrix();
                if (ratio < 1f) matrix.postScale(ratio, ratio);
                int rotation = rotation(bytes);
                if (rotation != 0) matrix.postRotate(rotation);
                Bitmap result = matrix.isIdentity() ? bitmap
                    : Bitmap.createBitmap(bitmap, 0, 0, bitmap.getWidth(), bitmap.getHeight(), matrix, true);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                result.compress(Bitmap.CompressFormat.JPEG, quality, out);
                JSObject response = new JSObject();
                response.put("data", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
                response.put("width", result.getWidth());
                response.put("height", result.getHeight());
                if (result != bitmap) result.recycle();
                bitmap.recycle();
                call.resolve(response);
            } catch (OutOfMemoryError | RuntimeException error) {
                call.reject("El teléfono no pudo reducir la foto");
            }
        }).start();
    }

    private static int rotation(byte[] bytes) {
        try {
            int orientation = new ExifInterface(new ByteArrayInputStream(bytes))
                .getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            if (orientation == ExifInterface.ORIENTATION_ROTATE_90) return 90;
            if (orientation == ExifInterface.ORIENTATION_ROTATE_180) return 180;
            if (orientation == ExifInterface.ORIENTATION_ROTATE_270) return 270;
        } catch (Exception ignored) { }
        return 0;
    }
}
