package com.karaoke.tv;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        setContentView(web);
        web.loadUrl(getString(R.string.app_url));
    }

    // Back first goes to the page (player -> browse); exits only if the page didn't use it.
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("typeof tvBack==='function'&&tvBack()", v -> { if (!"true".equals(v)) finish(); });
    }
}
