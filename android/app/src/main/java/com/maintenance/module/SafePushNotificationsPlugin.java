package com.maintenance.module;

import android.Manifest;
import android.content.Context;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.getcapacitor.Logger;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.lang.reflect.Method;
import java.util.List;

/**
 * Guards Firebase-backed push registration when google-services.json is absent
 * so Capacitor's background plugin thread cannot throw an uncaught exception.
 */
@CapacitorPlugin(
    name = "PushNotifications",
    permissions = @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "receive")
)
public class SafePushNotificationsPlugin extends PushNotificationsPlugin {

    private boolean isFirebaseConfigured() {
        Context context = getContext();
        if (context == null) {
            return false;
        }

        int googleAppIdRes = context
            .getResources()
            .getIdentifier("google_app_id", "string", context.getPackageName());
        if (googleAppIdRes == 0) {
            return false;
        }

        try {
            Class<?> firebaseAppClass = Class.forName("com.google.firebase.FirebaseApp");
            Method getAppsMethod = firebaseAppClass.getMethod("getApps", Context.class);
            Object apps = getAppsMethod.invoke(null, context);
            if (apps instanceof List<?> appList && !appList.isEmpty()) {
                return true;
            }
            Method initializeMethod = firebaseAppClass.getMethod("initializeApp", Context.class);
            return initializeMethod.invoke(null, context) != null;
        } catch (Throwable err) {
            Logger.warn("PushNotifications", "Firebase is not initialized: " + err.getMessage());
            return false;
        }
    }

    @Override
    public void load() {
        try {
            super.load();
        } catch (Throwable err) {
            Logger.warn("PushNotifications", "PushNotifications load warning: " + err.getMessage());
        }
    }

    @Override
    @PluginMethod
    public void register(PluginCall call) {
        if (!isFirebaseConfigured()) {
            String message = "Push notifications are disabled in this APK build (google-services.json not configured).";
            Logger.warn("PushNotifications", message);
            sendError(message);
            call.reject(message);
            return;
        }

        try {
            super.register(call);
        } catch (Throwable err) {
            String message = err.getMessage() != null ? err.getMessage() : "Push registration failed.";
            Logger.error("PushNotifications", "Push registration failed safely", err);
            sendError(message);
            call.reject(message);
        }
    }

    @Override
    @PluginMethod
    public void unregister(PluginCall call) {
        if (!isFirebaseConfigured()) {
            call.resolve();
            return;
        }

        try {
            super.unregister(call);
        } catch (Throwable err) {
            String message = err.getMessage() != null ? err.getMessage() : "Push unregistration failed.";
            Logger.error("PushNotifications", "Push unregistration failed safely", err);
            call.reject(message);
        }
    }
}
