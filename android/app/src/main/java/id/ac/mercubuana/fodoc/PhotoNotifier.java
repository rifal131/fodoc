package id.ac.mercubuana.fodoc;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Shows "foto baru" as Android notifications (heads-up banner at the top of the screen)
 * while the app is closed. The web app hands over the login token and the notification
 * ids it has already shown; background jobs poll GET /api/me/notifications about once a minute.
 * Two one-off jobs take turns (each schedules the other when it finishes), and a 15-minute
 * periodic job restarts that chain if Android ever drops it.
 */
final class PhotoNotifier {
    static final int JOB_SAFETY = 4201;
    static final int JOB_SOON_A = 4202;
    static final int JOB_SOON_B = 4203;
    private static final int NOTIFICATION_ID = 7001;
    private static final String PREFS = "fodoc_notifier";
    private static final String CHANNEL = "foto_baru";
    private static final long SOON_MS = 60 * 1000L;
    private static final long SAFETY_MS = 15 * 60 * 1000L; // shortest period Android allows

    static volatile boolean appVisible;

    private PhotoNotifier() {}

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** Message from the web app: {"type":"session","token":"...","role":"...","id":"..."} or {"type":"seen","ids":[...]}. */
    static boolean handleMessage(Context context, String json) {
        try {
            JSONObject message = new JSONObject(json);
            if ("seen".equals(message.optString("type"))) {
                JSONArray ids = message.optJSONArray("ids");
                Set<String> seen = new HashSet<>(prefs(context).getStringSet("seen", Collections.emptySet()));
                for (int i = 0; ids != null && i < ids.length(); i++) seen.add(ids.optString(i));
                prefs(context).edit().putStringSet("seen", seen).apply();
                return false;
            }
            String token = message.optString("token", "");
            String role = message.optString("role", "");
            String user = message.optString("id", "");
            if (token.isEmpty() || !("mahasiswa".equals(role) || "non_mahasiswa".equals(role))) {
                stop(context);
                return false;
            }
            SharedPreferences.Editor edit = prefs(context).edit().putString("token", token);
            if (!user.equals(prefs(context).getString("user", ""))) edit.putString("user", user).remove("seen");
            edit.apply();
            schedule(context);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static void schedule(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null) return;
        if (jobs.getPendingJob(JOB_SAFETY) == null) {
            jobs.schedule(job(context, JOB_SAFETY).setPeriodic(SAFETY_MS).build());
        }
        scheduleNext(context, 0);
    }

    /**
     * Queues the next check about a minute from now. {@code finishedJob} is the job that just ran
     * (0 when called from the app); a one-off job always hands over to the other id, because
     * rescheduling its own id while it is still running would stop it.
     */
    static void scheduleNext(Context context, int finishedJob) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null || !prefs(context).contains("token")) return;
        int next = finishedJob == JOB_SOON_A ? JOB_SOON_B : JOB_SOON_A;
        int other = next == JOB_SOON_A ? JOB_SOON_B : JOB_SOON_A;
        if (jobs.getPendingJob(next) != null) return;
        if (other != finishedJob && jobs.getPendingJob(other) != null) return; // chain already running
        jobs.schedule(job(context, next).setMinimumLatency(SOON_MS).build());
    }

    private static JobInfo.Builder job(Context context, int id) {
        return new JobInfo.Builder(id, new ComponentName(context, PhotoCheckJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true);
    }

    static void stop(Context context) {
        prefs(context).edit().clear().apply();
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null) return;
        jobs.cancel(JOB_SAFETY);
        jobs.cancel(JOB_SOON_A);
        jobs.cancel(JOB_SOON_B);
    }

    static void clearShown(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager != null) manager.cancel(NOTIFICATION_ID);
    }

    /** Runs on a background thread from PhotoCheckJob. */
    static void check(Context context) throws IOException {
        SharedPreferences prefs = prefs(context);
        String token = prefs.getString("token", null);
        if (token == null || appVisible) return; // the open app polls on its own every 20 seconds

        HttpURLConnection connection = open(BuildConfig.BACKEND + "/api/me/notifications", token);
        int code = connection.getResponseCode();
        if (code == 401 || code == 403) {
            // Session expired or logged out elsewhere: stay quiet until the next login.
            stop(context);
            return;
        }
        if (code != 200) return;
        JSONArray items;
        try (InputStream in = connection.getInputStream()) {
            items = new JSONArray(read(in));
        } catch (Exception e) {
            return;
        } finally {
            connection.disconnect();
        }

        boolean firstRun = !prefs.contains("seen");
        Set<String> seen = new HashSet<>(prefs.getStringSet("seen", Collections.emptySet()));
        Set<String> current = new HashSet<>();
        List<JSONObject> fresh = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id");
            current.add(id);
            if (!seen.contains(id) && !item.optBoolean("read") && !firstRun) fresh.add(item);
        }
        // The API returns the 50 newest notifications, so this keeps the stored set small.
        seen.retainAll(current);
        seen.addAll(current);
        prefs.edit().putStringSet("seen", seen).apply();

        if (fresh.isEmpty() || appVisible) return; // the open app shows its own banner
        show(context, fresh, token);
    }

    private static void show(Context context, List<JSONObject> fresh, String token) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null || !manager.areNotificationsEnabled()) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Foto baru", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("Pemberitahuan saat ada foto baru yang memuat wajahmu");
        manager.createNotificationChannel(channel);

        JSONObject newest = fresh.get(0);
        String title = fresh.size() == 1 ? "Foto baru untukmu" : fresh.size() + " foto baru untukmu";
        String text = newest.optString("message", "Ada foto baru di Galeri Pribadi.");

        Intent open = new Intent(context, MainActivity.class)
                .putExtra(MainActivity.EXTRA_PATH, "/gallery")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent tap = PendingIntent.getActivity(context, 0, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        Notification.Builder builder = new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_fodoc)
                .setColor(0xFF155ED4)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_SOCIAL)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(tap);

        Bitmap photo = thumbnail(newest.optString("photo_url", ""), token);
        if (photo != null) {
            builder.setLargeIcon(photo)
                    .setStyle(new Notification.BigPictureStyle().bigPicture(photo).setSummaryText(text));
        } else if (fresh.size() > 1) {
            Notification.InboxStyle inbox = new Notification.InboxStyle();
            for (int i = 0; i < Math.min(5, fresh.size()); i++) inbox.addLine(fresh.get(i).optString("message"));
            builder.setStyle(inbox);
        } else {
            builder.setStyle(new Notification.BigTextStyle().bigText(text));
        }
        manager.notify(NOTIFICATION_ID, builder.build());
    }

    private static Bitmap thumbnail(String path, String token) {
        if (!path.startsWith("/api/files/")) return null;
        try {
            String url = BuildConfig.BACKEND + path + "?w=480&auth=" + Uri.encode(token);
            HttpURLConnection connection = open(url, token);
            try (InputStream in = connection.getInputStream()) {
                return connection.getResponseCode() == 200 ? BitmapFactory.decodeStream(in) : null;
            } finally {
                connection.disconnect();
            }
        } catch (Exception e) {
            return null;
        }
    }

    private static HttpURLConnection open(String url, String token) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(20000);
        connection.setRequestProperty("Authorization", "Bearer " + token);
        connection.setRequestProperty("Accept", "application/json, image/*");
        return connection;
    }

    private static String read(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
        return out.toString(StandardCharsets.UTF_8.name());
    }
}
