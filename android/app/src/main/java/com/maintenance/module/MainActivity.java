package com.maintenance.module;

import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private OnBackPressedCallback backPressedCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register after PluginManager loads capacitor.plugins.json so our safe wrapper overrides PushNotifications.
        initialPlugins.add(SafePushNotificationsPlugin.class);
        super.onCreate(savedInstanceState);

        try {
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
                getWindow(),
                getWindow().getDecorView()
            );
            if (controller != null) {
                controller.setAppearanceLightStatusBars(true);
                controller.setAppearanceLightNavigationBars(true);
            }
        } catch (Throwable ignored) {
            // Keep app running on devices where bar contrast control fails.
        }

        if (bridge != null && bridge.getWebView() != null) {
            WebSettings settings = bridge.getWebView().getSettings();
            settings.setTextZoom(100);
            settings.setUseWideViewPort(true);
            settings.setLoadWithOverviewMode(true);
        }

        backPressedCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView == null) {
                    finishOrDispatchBack();
                    return;
                }

                webView.evaluateJavascript(
                    "(function(){try{return window.__gearTrackHandleBack?Boolean(window.__gearTrackHandleBack()):false;}catch(e){return false;}})()",
                    value -> {
                        if (isFinishing() || isDestroyed()) {
                            return;
                        }
                        if ("true".equals(value)) {
                            return;
                        }
                        if (webView.canGoBack()) {
                            webView.goBack();
                        } else {
                            finishOrDispatchBack();
                        }
                    }
                );
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backPressedCallback);
    }

    private void finishOrDispatchBack() {
        if (backPressedCallback != null) {
            backPressedCallback.setEnabled(false);
            getOnBackPressedDispatcher().onBackPressed();
            backPressedCallback.setEnabled(true);
        } else {
            finish();
        }
    }
}
