'use client';

import { useEffect } from 'react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications, type Token } from '@capacitor/push-notifications';
import { useAuth } from '@/context/AuthContext';

export function NativePushRegistration() {
  const { user, isLoading } = useAuth();

  useEffect(() => {
    if (
      isLoading ||
      !user?.uid ||
      !Capacitor.isNativePlatform() ||
      !Capacitor.isPluginAvailable('PushNotifications')
    ) {
      return;
    }

    let cancelled = false;
    let removeRegistration: PluginListenerHandle | undefined;
    let removeError: PluginListenerHandle | undefined;
    let removeReceived: PluginListenerHandle | undefined;
    let removeAction: PluginListenerHandle | undefined;

    const saveToken = async (token: Token) => {
      try {
        const response = await fetch('/api/push-devices', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: token.value, platform: Capacitor.getPlatform() }),
        });
        if (!response.ok) console.warn('Could not save this device for push notifications.');
      } catch (error) {
        console.warn('Push token registration failed:', error);
      }
    };

    const setup = async () => {
      try {
        removeRegistration = await PushNotifications.addListener('registration', saveToken);
        removeError = await PushNotifications.addListener('registrationError', error => {
          console.warn('Native push registration error:', error);
        });
        removeReceived = await PushNotifications.addListener('pushNotificationReceived', notification => {
          window.dispatchEvent(new CustomEvent('native-push-received', { detail: notification }));
        });
        removeAction = await PushNotifications.addListener('pushNotificationActionPerformed', event => {
          const url = event.notification.data?.url;
          if (typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')) window.location.assign(url);
        });

        const current = await PushNotifications.checkPermissions();
        const permission = current.receive === 'granted'
          ? current
          : await PushNotifications.requestPermissions();
        if (cancelled || permission.receive !== 'granted') return;

        await PushNotifications.register();
      } catch (error) {
        console.warn('Native notifications are unavailable on this build:', error);
      }
    };

    void setup();
    return () => {
      cancelled = true;
      void removeRegistration?.remove();
      void removeError?.remove();
      void removeReceived?.remove();
      void removeAction?.remove();
    };
  }, [isLoading, user?.uid]);

  return null;
}
