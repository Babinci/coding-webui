package dev.copernicus.remote;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.net.URI;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;

public final class MainActivity extends Activity {
    private static final int FILE_REQUEST = 100;
    private static final int AUDIO_REQUEST = 101;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private CredentialStore credentialStore;
    private Credentials credentials;
    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private boolean pendingNativeVoice;
    private SpeechRecognizer speechRecognizer;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        credentialStore = new CredentialStore(this);
        credentials = credentialStore.load();
        if (credentials == null) showLogin(null); else showWeb();
    }

    private void showLogin(String message) {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        disposeWebView();
        ScrollView scroll = new ScrollView(this);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setGravity(Gravity.CENTER_HORIZONTAL);
        content.setPadding(dp(28), dp(48), dp(28), dp(32));
        scroll.addView(content, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView mark = text("✦", 38, Gravity.CENTER);
        mark.setTextColor(Color.rgb(79, 110, 247));
        content.addView(mark, matchWrap());
        TextView title = text("Coding WebUI Remote", 26, Gravity.CENTER);
        title.setPadding(0, dp(8), 0, dp(6));
        content.addView(title, matchWrap());
        TextView subtitle = text("Secure access to your coding sessions", 15, Gravity.CENTER);
        subtitle.setAlpha(0.7f);
        subtitle.setPadding(0, 0, 0, dp(28));
        content.addView(subtitle, matchWrap());

        EditText url = input("Server URL", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        EditText username = input("Username", InputType.TYPE_CLASS_TEXT);
        EditText password = input("Password", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        if (credentials != null) {
            url.setText(credentials.url);
            username.setText(credentials.username);
            password.setText(credentials.password);
        }
        content.addView(url, fieldParams());
        content.addView(username, fieldParams());
        content.addView(password, fieldParams());

        TextView status = text(message == null ? "HTTPS is required. Login is encrypted with Android Keystore." : message, 13, Gravity.CENTER);
        status.setAlpha(message == null ? 0.65f : 1f);
        status.setTextColor(message == null ? currentTextColor() : Color.rgb(207, 58, 58));
        status.setPadding(0, dp(4), 0, dp(16));
        content.addView(status, matchWrap());

        Button connect = new Button(this);
        connect.setText(credentials == null ? "Connect" : "Update connection");
        connect.setContentDescription("Connect to Coding WebUI");
        content.addView(connect, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)));
        if (credentials != null) {
            Button cancel = new Button(this);
            cancel.setText("Cancel");
            cancel.setOnClickListener(view -> showWeb());
            LinearLayout.LayoutParams cancelParams = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48));
            cancelParams.topMargin = dp(8);
            content.addView(cancel, cancelParams);
        }

        connect.setOnClickListener(view -> {
            final String normalized;
            try {
                normalized = ConnectionSettings.normalize(url.getText().toString());
                if (username.getText().toString().trim().isEmpty() || password.getText().toString().isEmpty()) {
                    throw new IllegalArgumentException("Username and password are required");
                }
            } catch (IllegalArgumentException error) {
                status.setText(error.getMessage());
                return;
            }
            Credentials candidate = new Credentials(normalized, username.getText().toString(), password.getText().toString());
            connect.setEnabled(false);
            status.setTextColor(currentTextColor());
            status.setText("Checking secure connection…");
            verify(candidate, result -> {
                connect.setEnabled(true);
                if (result != null) {
                    status.setTextColor(Color.rgb(207, 58, 58));
                    status.setText(result);
                    return;
                }
                try {
                    credentialStore.save(candidate);
                    credentials = candidate;
                    android.webkit.WebViewDatabase.getInstance(this).clearHttpAuthUsernamePassword();
                    showWeb();
                } catch (Exception error) {
                    status.setText("Could not securely save the login. " + error.getClass().getSimpleName());
                }
            });
        });

        setContentView(scroll);
        if (credentials == null) url.requestFocus();
    }

    private void verify(Credentials candidate, java.util.function.Consumer<String> result) {
        network.execute(() -> {
            String error = null;
            HttpsURLConnection connection = null;
            try {
                URI health = URI.create(candidate.url).resolve("api/health");
                connection = (HttpsURLConnection) health.toURL().openConnection();
                connection.setConnectTimeout(12_000);
                connection.setReadTimeout(12_000);
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Authorization", candidate.authorizationHeader());
                connection.setRequestProperty("Accept", "application/json");
                int status = connection.getResponseCode();
                if (status == 401) error = "That username or password was rejected.";
                else if (status != 200) error = "Server returned HTTP " + status + ". Check its public-host and HTTPS setup.";
            } catch (Exception failure) {
                error = "Could not reach that HTTPS server: " + safeMessage(failure);
            } finally {
                if (connection != null) connection.disconnect();
            }
            String finalError = error;
            main.post(() -> result.accept(finalError));
        });
    }

    @SuppressWarnings("SetJavaScriptEnabled")
    private void showWeb() {
        if (credentials == null) {
            showLogin(null);
            return;
        }
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        disposeWebView();
        FrameLayout frame = new FrameLayout(this);
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setUserAgentString(settings.getUserAgentString() + " CodingWebUIAndroid/1.0");
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        webView.addJavascriptInterface(new AndroidBridge(), "CodingWebUIAndroid");
        webView.setWebViewClient(new RemoteWebViewClient());
        frame.addView(webView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        ProgressBar progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        frame.addView(progress, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(3), Gravity.TOP));
        webView.setWebChromeClient(new RemoteChromeClient() {
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setVisibility(value >= 100 ? View.GONE : View.VISIBLE);
            }
        });
        setContentView(frame);
        webView.loadUrl(credentials.url, Collections.singletonMap("Authorization", credentials.authorizationHeader()));
    }

    private final class RemoteWebViewClient extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String target = request.getUrl().toString();
            if (ConnectionSettings.sameOrigin(credentials.url, target)) return false;
            try { startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl())); } catch (ActivityNotFoundException ignored) { }
            return true;
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showLogin("Could not load the server. Check the URL, TLS certificate, and network, then retry.");
        }

        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (!request.isForMainFrame()) return;
            int status = response.getStatusCode();
            showLogin(status == 401
                    ? "The saved login was rejected. Update the username or password."
                    : "The server returned HTTP " + status + ". Check its public-host and HTTPS setup.");
        }

        @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, android.net.http.SslError error) {
            handler.cancel();
            showLogin("The server certificate is not trusted. Fix HTTPS instead of bypassing this warning.");
        }
    }

    private class RemoteChromeClient extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                Intent intent = params.createIntent();
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                startActivityForResult(intent, FILE_REQUEST);
                return true;
            } catch (ActivityNotFoundException error) {
                fileCallback = null;
                return false;
            }
        }

    }

    private final class AndroidBridge {
        @JavascriptInterface public void startVoice() { runOnUiThread(MainActivity.this::startNativeVoice); }
        @JavascriptInterface public void stopVoice() { runOnUiThread(MainActivity.this::stopNativeVoice); }
        @JavascriptInterface public void openSettings() { runOnUiThread(() -> showLogin(null)); }
    }

    private void startNativeVoice() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingNativeVoice = true;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, AUDIO_REQUEST);
            return;
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            sendVoiceEvent("error", "Android speech recognition is unavailable on this device.");
            return;
        }
        releaseRecognizer();
        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(this);
        speechRecognizer.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle params) { }
            @Override public void onBeginningOfSpeech() { }
            @Override public void onRmsChanged(float rms) { }
            @Override public void onBufferReceived(byte[] buffer) { }
            @Override public void onEndOfSpeech() { }
            @Override public void onEvent(int eventType, Bundle params) { }
            @Override public void onPartialResults(Bundle results) { sendVoiceEvent("partial", firstResult(results)); }
            @Override public void onResults(Bundle results) { sendVoiceEvent("done", firstResult(results)); releaseRecognizer(); }
            @Override public void onError(int error) { sendVoiceEvent("error", speechError(error)); releaseRecognizer(); }
        });
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        speechRecognizer.startListening(intent);
    }

    private void sendVoiceEvent(String type, String text) {
        if (webView != null) webView.evaluateJavascript(NativeVoiceEvent.script(type, text == null ? "" : text), null);
    }

    private void stopNativeVoice() {
        pendingNativeVoice = false;
        if (speechRecognizer != null) speechRecognizer.cancel();
        releaseRecognizer();
    }

    private static String firstResult(Bundle results) {
        ArrayList<String> values = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return values == null || values.isEmpty() ? "" : values.get(0);
    }

    private static String speechError(int error) {
        if (error == SpeechRecognizer.ERROR_NO_MATCH) return "No speech was recognized. Try again.";
        if (error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) return "No speech was heard. Try again.";
        if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) return "Microphone permission is required.";
        if (error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) return "Speech recognition needs a working network connection.";
        return "Android speech recognition stopped (error " + error + ").";
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode != AUDIO_REQUEST) return;
        boolean granted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (pendingNativeVoice) {
            pendingNativeVoice = false;
            if (granted) startNativeVoice(); else sendVoiceEvent("error", "Microphone permission is required.");
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_REQUEST || fileCallback == null) return;
        Uri[] parsed = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        if (parsed != null) {
            ArrayList<Uri> safe = new ArrayList<>();
            for (Uri uri : parsed) if ("content".equals(uri.getScheme()) && safe.size() < 4) safe.add(uri);
            parsed = safe.isEmpty() ? null : safe.toArray(new Uri[0]);
        }
        fileCallback.onReceiveValue(parsed);
        fileCallback = null;
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack(); else super.onBackPressed();
    }

    @Override protected void onStop() {
        if (speechRecognizer != null) {
            sendVoiceEvent("error", "Voice typing stopped when the app left the foreground.");
            stopNativeVoice();
        }
        super.onStop();
    }

    @Override protected void onDestroy() {
        releaseRecognizer();
        disposeWebView();
        network.shutdownNow();
        super.onDestroy();
    }

    private void releaseRecognizer() {
        if (speechRecognizer != null) speechRecognizer.destroy();
        speechRecognizer = null;
    }

    private void disposeWebView() {
        if (webView == null) return;
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        fileCallback = null;
        webView.stopLoading();
        webView.removeJavascriptInterface("CodingWebUIAndroid");
        webView.destroy();
        webView = null;
    }

    private EditText input(String hint, int type) {
        EditText field = new EditText(this);
        field.setHint(hint);
        field.setSingleLine(true);
        field.setInputType(type);
        field.setTextSize(16);
        field.setPadding(dp(16), 0, dp(16), 0);
        return field;
    }

    private TextView text(String value, int size, int gravity) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setGravity(gravity);
        return view;
    }

    private LinearLayout.LayoutParams fieldParams() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56));
        params.bottomMargin = dp(12);
        return params;
    }

    private LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private int currentTextColor() {
        return new TextView(this).getTextColors().getDefaultColor();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static String safeMessage(Exception error) {
        String message = error.getMessage();
        return message == null || message.trim().isEmpty() ? error.getClass().getSimpleName() : message;
    }
}
