package id.ac.mercubuana.fodoc;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import javax.net.ssl.HttpsURLConnection;

/** Save only a chosen FODOC image or the CSV template to an Android document URI. */
final class DocumentExport {
    private final String name;
    private final String csv;
    private final String photo;

    DocumentExport(String message) throws JSONException {
        JSONObject data = new JSONObject(message);
        csv = data.optString("csv");
        photo = data.optString("url");
        if (!csv.isEmpty() && csv.length() <= 4096) {
            name = "template_data_mahasiswa_umb.csv";
        } else if (csv.isEmpty() && photo.startsWith(BuildConfig.BACKEND + "/api/files/")
                && !Uri.parse(photo).getPath().contains("..")) {
            String file = data.getString("name").replaceAll("[^a-zA-Z0-9._ -]", "_");
            name = file.matches("(?i).+[.](jpe?g|png|webp)") ? file : "foto_fodoc.jpg";
        } else {
            throw new IllegalArgumentException("Unsupported file");
        }
    }

    Intent createIntent() {
        String lower = name.toLowerCase(java.util.Locale.ROOT);
        String type = !csv.isEmpty() ? "text/csv" : lower.endsWith(".png") ? "image/png"
                : lower.endsWith(".webp") ? "image/webp" : "image/jpeg";
        return new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(type).putExtra(Intent.EXTRA_TITLE, name);
    }

    void write(Context context, Uri target) {
        new Thread(() -> {
            try (OutputStream output = context.getContentResolver().openOutputStream(target)) {
                if (output == null) throw new IOException();
                if (!csv.isEmpty()) output.write(csv.getBytes(StandardCharsets.UTF_8));
                else download(output);
            } catch (IOException | SecurityException failure) {
                notifyUser(context, "Berkas gagal disimpan. Coba lagi.");
                return;
            }
            notifyUser(context, "Berkas tersimpan.");
        }, "FodocExport").start();
    }

    private void download(OutputStream output) throws IOException {
        HttpsURLConnection request = (HttpsURLConnection) new URL(photo).openConnection();
        request.setInstanceFollowRedirects(false);
        request.setConnectTimeout(15000);
        request.setReadTimeout(60000);
        try {
            if (request.getResponseCode() != 200 || request.getContentType() == null
                    || !request.getContentType().startsWith("image/")) throw new IOException();
            try (InputStream input = request.getInputStream()) {
                byte[] buffer = new byte[32768];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            }
        } finally {
            request.disconnect();
        }
    }

    private void notifyUser(Context context, String text) {
        new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(context, text, Toast.LENGTH_LONG).show());
    }
}
