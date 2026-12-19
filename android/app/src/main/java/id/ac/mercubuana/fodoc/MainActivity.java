package id.ac.mercubuana.fodoc;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.window.OnBackInvokedDispatcher;

import android.view.WindowInsets;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.util.Arrays;
import java.util.Collections;

public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://" + WebViewAssetLoader.DEFAULT_DOMAIN;
    static final String EXTRA_PATH = "id.ac.mercubuana.fodoc.PATH";
    private static final int CAMERA = 10, PICK_FILE = 11, SAVE_FILE = 12, NOTIFY = 13;
    private WebView web;
    private PermissionRequest camera;
    private ValueCallback<Uri[]> picker;
    private DocumentExport export;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout frame = new FrameLayout(this);
        web = new WebView(this);
        frame.addView(web);
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 35) {
            frame.setOnApplyWindowInsetsListener((view, window) -> {
                var safe = window.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        // Serve bundled React routes at a secure local origin, including on reload.
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/", new WebViewAssetLoader.AssetsPathHandler(this)).build();
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (url.toString().startsWith(ORIGIN + "/")) return false;
                if (isUpdateDownload(url)) openInBrowser(url);
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (!url.toString().startsWith(ORIGIN + "/")) return null;
                if (request.isForMainFrame()) url = Uri.parse(ORIGIN + "/index.html");
                WebResourceResponse response = assets.shouldInterceptRequest(url);
                if (response == null) return new WebResourceResponse("text/plain", "UTF-8", null);
                if (url.getPath().endsWith(".wasm")) response.setMimeType("application/wasm");
                if (request.isForMainFrame()) {
                    String policy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; " +
                            "style-src 'self' 'unsafe-inline'; connect-src 'self' " + BuildConfig.BACKEND +
                            " " + BuildConfig.WEB +
                            "; img-src 'self' data: blob: " + BuildConfig.BACKEND +
                            "; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'none'; " +
                            "object-src 'none'; base-uri 'none'; form-action 'none'";
                    response.setResponseHeaders(Collections.singletonMap("Content-Security-Policy", policy));
                }
                return response;
            }
        });
        web.setWebChromeClient(new BrowserControls());
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "FodocFiles", Collections.singleton(ORIGIN),
                    (view, message, origin, mainFrame, proxy) -> {
                        if (mainFrame && export == null) saveFile(message.getData());
                    });
            // Login token and shown notification ids for the background photo check.
            WebViewCompat.addWebMessageListener(web, "FodocSession", Collections.singleton(ORIGIN),
                    (view, message, origin, mainFrame, proxy) -> {
                        if (mainFrame && message.getData() != null
                                && PhotoNotifier.handleMessage(getApplicationContext(), message.getData())) {
                            askNotifications();
                        }
                    });
        }
        web.loadUrl(ORIGIN + startPath(getIntent()));
    }

    // Tapping a photo notification opens the gallery; other apps can only pick from this list.
    private static String startPath(Intent intent) {
        String path = intent == null ? null : intent.getStringExtra(EXTRA_PATH);
        return "/gallery".equals(path) || "/notifications".equals(path) ? path : "/";
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String path = startPath(intent);
        if (!"/".equals(path)) {
            web.evaluateJavascript("window.history.pushState(null, '', '" + path + "');"
                    + "window.dispatchEvent(new PopStateEvent('popstate'));", null);
        }
    }

    // Android 13+ needs permission before notifications can pop up. Ask once after login.
    private void askNotifications() {
        if (Build.VERSION.SDK_INT < 33
                || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        var prefs = getPreferences(MODE_PRIVATE);
        if (prefs.getBoolean("askedNotifications", false)) return;
        prefs.edit().putBoolean("askedNotifications", true).apply();
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFY);
    }

    // Only the APK published on the FODOC website may leave the app, opened in the phone's browser.
    private static boolean isUpdateDownload(Uri url) {
        String host = Uri.parse(BuildConfig.WEB).getHost();
        String path = url.getPath();
        return "https".equals(url.getScheme()) && host != null && host.equalsIgnoreCase(url.getHost())
                && path != null && path.startsWith("/app/");
    }

    private void openInBrowser(Uri url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Tidak ada browser untuk mengunduh pembaruan.", Toast.LENGTH_LONG).show();
        }
    }

    private class BrowserControls extends WebChromeClient {
        @Override public void onPermissionRequest(PermissionRequest request) {
            if (camera != null || !"https".equals(request.getOrigin().getScheme())
                    || !WebViewAssetLoader.DEFAULT_DOMAIN.equals(request.getOrigin().getAuthority())
                    || !Arrays.asList(request.getResources()).contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) {
                request.deny();
                return;
            }
            camera = request;
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                finishCameraRequest(true);
            } else {
                requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
            }
        }

        @Override public void onPermissionRequestCanceled(PermissionRequest request) {
            if (request == camera) camera = null;
        }

        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                    FileChooserParams params) {
            if (picker != null) picker.onReceiveValue(null);
            picker = callback;
            boolean csv = Arrays.stream(params.getAcceptTypes()).anyMatch(t -> t.contains("csv"));
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(csv ? "*/*" : "image/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            if (!csv) pick.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/jpeg", "image/png", "image/webp"});
            try {
                startActivityForResult(pick, PICK_FILE);
            } catch (ActivityNotFoundException e) {
                picker.onReceiveValue(null);
                picker = null;
                Toast.makeText(MainActivity.this, "Pemilih berkas tidak tersedia.", Toast.LENGTH_LONG).show();
            }
            return true;
        }
    }

    private void finishCameraRequest(boolean allow) {
        if (camera == null) return;
        if (allow) camera.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else camera.deny();
        camera = null;
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == CAMERA) finishCameraRequest(results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED);
    }

    private void saveFile(String message) {
        try {
            export = new DocumentExport(message);
            startActivityForResult(export.createIntent(), SAVE_FILE);
        } catch (Exception e) {
            export = null;
            Toast.makeText(this, "Tidak dapat membuka dialog penyimpanan.", Toast.LENGTH_LONG).show();
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == PICK_FILE && picker != null) {
            Uri[] files = WebChromeClient.FileChooserParams.parseResult(result, data);
            if (result == RESULT_OK && data != null && data.getClipData() != null) {
                var items = data.getClipData();
                files = new Uri[items.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = items.getItemAt(i).getUri();
            }
            if (files != null) {
                for (Uri file : files) {
                    if (file == null || !"content".equals(file.getScheme())) {
                        files = null;
                        break;
                    }
                }
            }
            picker.onReceiveValue(files);
            picker = null;
        } else if (code == SAVE_FILE && export != null) {
            if (result == RESULT_OK && data != null && data.getData() != null
                    && "content".equals(data.getData().getScheme())) {
                export.write(getApplicationContext(), data.getData());
            }
            export = null;
        }
    }

    private void handleBack() {
        web.evaluateJavascript("window.dispatchEvent(new Event('fodoc-back', { cancelable: true }))",
                unhandled -> { if ("true".equals(unhandled)) moveTaskToBack(true); });
    }

    @Override public void onBackPressed() { handleBack(); }
    @Override protected void onPause() {
        PhotoNotifier.appVisible = false;
        PhotoNotifier.scheduleNext(getApplicationContext(), 0); // check soon after leaving the app
        web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        web.onResume();
        PhotoNotifier.appVisible = true;
        PhotoNotifier.clearShown(this);
    }

    @Override protected void onDestroy() {
        finishCameraRequest(false);
        if (picker != null) picker.onReceiveValue(null);
        ((FrameLayout) web.getParent()).removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
