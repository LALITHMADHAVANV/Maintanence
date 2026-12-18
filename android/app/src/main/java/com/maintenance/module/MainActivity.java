package com.maintenance.module;

import android.graphics.Color;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private OnBackPressedCallback backPressedCallback;
    private long lastRootBackAtMs = 0L;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register after PluginManager loads capacitor.plugins.json so our safe wrapper overrides PushNotifications.
        initialPlugins.add(SafePushNotificationsPlugin.class);
        super.onCreate(savedInstanceState);

        applySafeSystemBarInsets();

        if (bridge != null && bridge.getWebView() != null) {
            WebSettings settings = bridge.getWebView().getSettings();
            settings.setTextZoom(100);
        }

        backPressedCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView == null) {
                    handleRootBack();
                    return;
                }

                String backScript =
                    "(function(){" +
                    "try{" +
                    "if(typeof window.__gearTrackHandleBack==='function'&&window.__gearTrackHandleBack()){return 'handled';}" +
                    "var ev=new CustomEvent('geartrack-back',{cancelable:true});" +
                    "window.dispatchEvent(ev);" +
                    "if(ev.defaultPrevented){return 'handled';}" +
                    "var navToggle=document.querySelector('button[aria-label=\"Open navigation\"][aria-expanded=\"true\"]');" +
                    "var openOverlay=document.querySelector('#workspace-notification-panel,[role=\"dialog\"][aria-modal=\"true\"],[aria-modal=\"true\"]');" +
                    "if(openOverlay){" +
                    "var closeBtn=openOverlay.querySelector('button[aria-label*=\"Close\" i],button[title*=\"Close\" i],button[aria-label*=\"Dismiss\" i]');" +
                    "if(closeBtn&&typeof closeBtn.click==='function'){closeBtn.click();return 'handled';}" +
                    "var backdrop=openOverlay.parentElement&&openOverlay.parentElement.querySelector('.fixed.inset-0');" +
                    "if(backdrop&&backdrop!==openOverlay&&typeof backdrop.click==='function'){backdrop.click();return 'handled';}" +
                    "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));" +
                    "if(navToggle){return 'handled';}" +
                    "return 'handled';" +
                    "}" +
                    "var scanBack=document.querySelector('button[aria-label=\"Back to scanned asset\"]');" +
                    "if(scanBack&&typeof scanBack.click==='function'&&window.location.search.indexOf('tab=ppm')===-1){scanBack.click();return 'handled';}" +
                    "var p=window.location.pathname||'';" +
                    "var m=p.match(/^\\/([^/]+)\\/(dashboard\\/.+|scan\\/.+|call-booking.*)$/);" +
                    "if(m){return 'subroute:/'+m[1]+'/dashboard';}" +
                    "if(p.indexOf('/dashboard/')===0||p.indexOf('/scan/')===0){return 'subroute:/dashboard';}" +
                    "return 'root';" +
                    "}catch(e){return 'root';}" +
                    "})()";

                webView.evaluateJavascript(backScript, value -> {
                    if (isFinishing() || isDestroyed()) {
                        return;
                    }
                    String cleaned = value == null ? "" : value.replace("\"", "");
                    if ("handled".equals(cleaned)) {
                        return;
                    }
                    if (webView.canGoBack()) {
                        webView.goBack();
                        return;
                    }
                    if (cleaned.startsWith("subroute:")) {
                        String fallbackUrl = cleaned.substring("subroute:".length());
                        webView.evaluateJavascript(
                            "window.location.assign(" + org.json.JSONObject.quote(fallbackUrl) + ");",
                            null
                        );
                        return;
                    }
                    handleRootBack();
                });
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backPressedCallback);
    }

    @SuppressWarnings("deprecation")
    private void applySafeSystemBarInsets() {
        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            getWindow().setStatusBarColor(Color.WHITE);
            getWindow().setNavigationBarColor(Color.WHITE);
            View decorView = getWindow().getDecorView();
            decorView.setBackgroundColor(Color.WHITE);

            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), decorView);
            if (controller != null) {
                controller.setAppearanceLightStatusBars(true);
                controller.setAppearanceLightNavigationBars(true);
            }

            View contentView = findViewById(android.R.id.content);
            if (contentView != null) {
                ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, insets) -> {
                    Insets bars = insets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                    );
                    Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                    boolean imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime());
                    v.setPadding(
                        bars.left,
                        bars.top,
                        bars.right,
                        imeVisible ? Math.max(bars.bottom, ime.bottom) : bars.bottom
                    );
                    return new WindowInsetsCompat.Builder(insets)
                        .setInsets(
                            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(),
                            Insets.NONE
                        )
                        .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                        .setVisible(WindowInsetsCompat.Type.ime(), false)
                        .build();
                });
                ViewCompat.requestApplyInsets(contentView);
            }
        } catch (Throwable ignored) {
            // Keep app running even if system bar inset configuration fails on an older ROM.
        }
    }

    private void handleRootBack() {
        long now = SystemClock.elapsedRealtime();
        if (now - lastRootBackAtMs < 2000L) {
            finishOrDispatchBack();
        } else {
            lastRootBackAtMs = now;
            Toast.makeText(this, "Press back again to exit", Toast.LENGTH_SHORT).show();
        }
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
