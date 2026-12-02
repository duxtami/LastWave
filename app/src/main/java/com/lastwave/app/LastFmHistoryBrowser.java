package com.lastwave.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * Reads public Last.fm library pages using a separate, ordinary browser session.
 * Remote pages never receive AndroidBridge or access to the app's saved data.
 * Browser verification is shown to the user; it is never bypassed.
 * All methods run on the UI thread.
 */
final class LastFmHistoryBrowser {
    // Transfer only import data, not advertising/scripts or the full remote DOM.
    private static final String PAGE_SNAPSHOT_SCRIPT = "(function(){"
            + "var d=document.implementation.createHTMLDocument(document.title);"
            + "function copy(selector,parent){document.querySelectorAll(selector).forEach(function(e){parent.appendChild(e.cloneNode(true));});}"
            + "copy('h1.header-title,.pagination,.footer-timezone',d.body);"
            + "var table=d.createElement('table'),tbody=d.createElement('tbody');table.appendChild(tbody);d.body.appendChild(table);"
            + "copy('.chartlist-row',tbody);"
            + "var text=d.createElement('p');text.textContent=(document.body?document.body.innerText||document.body.textContent:'').slice(0,65536);d.body.appendChild(text);"
            + "d.querySelectorAll('script,style,iframe,img,video,audio').forEach(function(e){e.remove();});"
            + "var html=d.documentElement.outerHTML,tooLarge=html.length>262144;"
            + "return JSON.stringify({url:location.href,title:document.title,"
            + "rows:!!document.querySelector('.chartlist-row'),zone:!!document.querySelector('.footer-timezone strong'),"
            + "tooLarge:tooLarge,html:tooLarge?'':html});})()";

    interface Listener {
        void onResult(String requestId, String html, String error);
    }

    private final WebView browser;
    private final Dialog dialog;
    private final Listener listener;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final TextView message;
    private String pendingId;
    private String expectedPath;
    private String targetUrl;
    private int expectedPage;
    private boolean inspecting;
    private boolean disposed;
    private int attempts;
    private final Runnable poll = this::inspectPage;
    private final Runnable timeout = () -> finish("", "Last.fm did not finish loading. Complete browser verification or try again later.");

    @SuppressLint("SetJavaScriptEnabled")
    LastFmHistoryBrowser(Activity activity, Listener listener) {
        this.listener = listener;
        browser = new WebView(activity);
        WebSettings settings = browser.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // No JavascriptInterface is added to this browser.

        dialog = new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setBackgroundColor(Color.WHITE);
        message = new TextView(activity);
        message.setTextColor(Color.BLACK);
        int padding = Math.round(16 * activity.getResources().getDisplayMetrics().density);
        message.setPadding(padding, padding, padding, padding);
        message.setText("Last.fm may ask you to verify your browser. Complete verification, then tap Continue. Only public listening history is imported.");
        layout.addView(message);
        layout.addView(browser, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        LinearLayout actions = new LinearLayout(activity);
        Button cancel = new Button(activity);
        cancel.setText("Cancel import");
        cancel.setOnClickListener(view -> finish("", "Import cancelled."));
        Button resume = new Button(activity);
        resume.setText("Continue");
        resume.setOnClickListener(view -> {
            if (matchesTarget(browser.getUrl())) inspectPage();
            else browser.loadUrl(targetUrl);
        });
        actions.addView(cancel, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        actions.addView(resume, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        layout.addView(actions);
        dialog.setContentView(layout);
        dialog.setOnCancelListener(ignored -> finish("", "Import cancelled."));
        browser.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // Verification providers can navigate their own frames. Only the
                // main frame must stay on the requested Last.fm library route.
                return request.isForMainFrame() && !isAllowedNavigation(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !isAllowedNavigation(Uri.parse(url));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (pendingId != null && !disposed) inspectPage();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) finish("", "Could not load Last.fm's public history. Check your connection and try again.");
            }
        });
    }

    void requestPage(String requestId, String username, int page) {
        if (disposed) return;
        if (pendingId != null) {
            listener.onResult(requestId, "", "A Last.fm page is already loading.");
            return;
        }
        if (!username.matches("[A-Za-z0-9_-]{1,64}") || page < 1 || page > 1000000) {
            listener.onResult(requestId, "", "Enter a valid Last.fm username.");
            return;
        }
        pendingId = requestId;
        expectedPage = page;
        Uri target = new Uri.Builder().scheme("https").authority("www.last.fm")
                .appendPath("user").appendPath(username).appendPath("library")
                .appendQueryParameter("page", String.valueOf(page)).build();
        targetUrl = target.toString();
        expectedPath = target.getPath();
        attempts = 0;
        handler.postDelayed(timeout, 180000);
        // Give the website a normal visible viewport for the initial page.
        // Later pages reuse this browser session without interrupting progress.
        if (page == 1) showVerification();
        browser.loadUrl(targetUrl);
    }

    private boolean isAllowedNavigation(Uri uri) {
        if (!"https".equals(uri.getScheme()) || !"www.last.fm".equalsIgnoreCase(uri.getHost())) return false;
        String path = uri.getPath();
        return expectedPath != null && (expectedPath.equalsIgnoreCase(path)
                || (path != null && path.startsWith("/_fs-ch-")));
    }

    private boolean matchesTarget(String url) {
        if (url == null || expectedPath == null) return false;
        Uri uri = Uri.parse(url);
        if (!isAllowedNavigation(uri) || !expectedPath.equalsIgnoreCase(uri.getPath())) return false;
        String page = uri.getQueryParameter("page");
        return String.valueOf(expectedPage).equals(page) || (expectedPage == 1 && page == null);
    }

    private void inspectPage() {
        if (disposed || pendingId == null || inspecting) return;
        inspecting = true;
        final String requestId = pendingId;
        browser.evaluateJavascript(PAGE_SNAPSHOT_SCRIPT, encoded -> {
            inspecting = false;
            if (disposed || pendingId == null || !pendingId.equals(requestId)) return;
            try {
                Object decoded = new JSONTokener(encoded).nextValue();
                if (!(decoded instanceof String)) throw new IllegalArgumentException("Page unavailable");
                JSONObject result = new JSONObject((String) decoded);
                String title = result.optString("title").toLowerCase(java.util.Locale.ROOT);
                String html = result.optString("html");
                boolean challenge = title.contains("challenge") || title.contains("just a moment")
                        || title.contains("verify") || title.contains("captcha");
                if (challenge || !matchesTarget(result.optString("url"))) {
                    showVerification();
                    schedulePoll();
                } else if (result.optBoolean("rows") && !result.optBoolean("zone") && attempts++ < 10) {
                    // The site's timezone footer can arrive after its first paint.
                    browser.evaluateJavascript("(function(){var e=document.querySelector('.footer-timezone');if(e)e.scrollIntoView();})()", null);
                    schedulePoll();
                } else if (result.optBoolean("tooLarge")) {
                    finish("", "Last.fm returned an unexpectedly large page.");
                } else {
                    finish(html, "");
                }
            } catch (Exception error) {
                finish("", "Could not read Last.fm's public history page.");
            }
        });
    }

    private void schedulePoll() {
        handler.removeCallbacks(poll);
        handler.postDelayed(poll, 1500);
    }

    private void showVerification() {
        if (!dialog.isShowing()) {
            dialog.show();
            Window window = dialog.getWindow();
            if (window != null) window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        }
    }

    private void finish(String html, String error) {
        if (pendingId == null) return;
        String id = pendingId;
        pendingId = null;
        handler.removeCallbacks(poll);
        handler.removeCallbacks(timeout);
        dialog.hide();
        listener.onResult(id, html, error);
    }

    void dispose() {
        if (disposed) return;
        finish("", "Import cancelled.");
        disposed = true;
        handler.removeCallbacksAndMessages(null);
        dialog.dismiss();
        browser.stopLoading();
        if (browser.getParent() instanceof ViewGroup) ((ViewGroup) browser.getParent()).removeView(browser);
        browser.destroy();
    }
}
