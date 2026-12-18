'use client';

import React, { useEffect, useState } from 'react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications, type PushNotificationSchema, type Token } from '@capacitor/push-notifications';
import { Bell, CheckCircle2, X } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';

declare global {
  interface Window {
    __gearTrackHandleBack?: () => boolean;
  }
}

type ForegroundPushBanner = {
  id: string;
  title: string;
  body: string;
  url: string;
  isResolved: boolean;
};

function resolvePushDestination(
  data: Record<string, unknown> | undefined,
  fallbackCompanySlug?: string | null
): string {
  const rawUrl = typeof data?.url === 'string' ? data.url.trim() : '';
  if (rawUrl.startsWith('/') && !rawUrl.startsWith('//')) {
    return rawUrl;
  }

  if (data?.type === 'REPAIR_COMPLETED') {
    const params = new URLSearchParams();
    if (typeof data.ticketId === 'string' && data.ticketId) params.set('ticketId', data.ticketId);
    if (typeof data.machineId === 'string' && data.machineId) params.set('machineId', data.machineId);
    if (typeof data.unit === 'string' && data.unit) params.set('unit', data.unit);
    if (typeof data.machineType === 'string' && data.machineType) params.set('machineType', data.machineType);
    const slug = (fallbackCompanySlug || 'sahana').toLowerCase();
    return `/${encodeURIComponent(slug)}/resolved-machine?${params.toString()}`;
  }

  return '';
}

export function NativePushRegistration() {
  const { user, isLoading } = useAuth();
  const [foregroundBanner, setForegroundBanner] = useState<ForegroundPushBanner | null>(null);

  useEffect(() => {
    const handleNativeBack = (): boolean => {
      const event = new CustomEvent('geartrack-back', { cancelable: true });
      window.dispatchEvent(event);
      if (event.defaultPrevented) {
        return true;
      }

      const openDialogOrPanel = document.querySelector(
        '#workspace-notification-panel, [role="dialog"][aria-modal="true"]'
      );
      if (openDialogOrPanel) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return true;
      }

      return false;
    };

    window.__gearTrackHandleBack = handleNativeBack;
    return () => {
      if (window.__gearTrackHandleBack === handleNativeBack) {
        delete window.__gearTrackHandleBack;
      }
    };
  }, []);

  useEffect(() => {
    if (!foregroundBanner) return;
    const timer = window.setTimeout(() => setForegroundBanner(null), 12000);
    return () => window.clearTimeout(timer);
  }, [foregroundBanner]);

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

    const showForegroundPush = (notification: PushNotificationSchema) => {
      const data = notification.data as Record<string, unknown> | undefined;
      const url = resolvePushDestination(data, user?.companySlug);
      const title = notification.title || (data?.type === 'REPAIR_COMPLETED' ? 'Repair work completed' : 'GEAR TRACK');
      const body = notification.body || '';
      if (!title && !body) return;

      setForegroundBanner({
        id: notification.id || `${Date.now()}`,
        title,
        body,
        url,
        isResolved: data?.type === 'REPAIR_COMPLETED',
      });
    };

    const setup = async () => {
      try {
        removeRegistration = await PushNotifications.addListener('registration', saveToken);
        removeError = await PushNotifications.addListener('registrationError', error => {
          console.warn('Native push registration error:', error);
        });
        removeReceived = await PushNotifications.addListener('pushNotificationReceived', notification => {
          window.dispatchEvent(new CustomEvent('native-push-received', { detail: notification }));
          showForegroundPush(notification);
        });
        removeAction = await PushNotifications.addListener('pushNotificationActionPerformed', event => {
          const data = event.notification.data as Record<string, unknown> | undefined;
          const url = resolvePushDestination(data, user?.companySlug);
          if (url) window.location.assign(url);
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
  }, [isLoading, user?.companySlug, user?.uid]);

  if (!foregroundBanner) return null;

  return (
    <div
      role="status"
      className="fixed inset-x-3 top-[calc(0.75rem+env(safe-area-inset-top,0px))] z-[70] mx-auto max-w-md"
    >
      <div className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-lg ring-1 ring-slate-900/5">
        <button
          type="button"
          onClick={() => {
            const target = foregroundBanner.url;
            setForegroundBanner(null);
            if (target) window.location.assign(target);
          }}
          className="flex flex-1 cursor-pointer items-start gap-3 text-left"
        >
          <span
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
              foregroundBanner.isResolved
                ? 'bg-emerald-100 text-emerald-600'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            {foregroundBanner.isResolved ? (
              <CheckCircle2 className="h-5 w-5" />
            ) : (
              <Bell className="h-4 w-4" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <strong className="block text-sm font-bold text-slate-900">
              {foregroundBanner.title}
            </strong>
            {foregroundBanner.body && (
              <span className="mt-0.5 block text-xs leading-snug text-slate-600">
                {foregroundBanner.body}
              </span>
            )}
          </span>
        </button>
        <button
          type="button"
          aria-label="Dismiss notification"
          onClick={() => setForegroundBanner(null)}
          className="shrink-0 cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
