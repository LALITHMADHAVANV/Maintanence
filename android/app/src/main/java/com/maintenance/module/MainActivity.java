package com.maintenance.module;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Register after PluginManager loads capacitor.plugins.json so our safe wrapper overrides PushNotifications.
        initialPlugins.add(SafePushNotificationsPlugin.class);
        super.onCreate(savedInstanceState);
        try {
            EdgeToEdge.enable(this);
        } catch (Throwable ignored) {
            // Keep app running on devices where edge-to-edge configuration fails.
        }
    }
}
