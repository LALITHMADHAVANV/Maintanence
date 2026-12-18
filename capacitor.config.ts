import type { CapacitorConfig } from '@capacitor/cli';

const appUrl =
  process.env.CAPACITOR_SERVER_URL?.trim() || 'https://maintanence-zeta.vercel.app';

const config: CapacitorConfig = {
  appId: 'com.maintenance.module',
  appName: 'GEAR TRACK',
  webDir: 'mobile-shell',
  android: {
    allowMixedContent: false,
  },
  plugins: {
    SystemBars: {
      style: 'LIGHT',
      insetsHandling: 'disable',
    },
  },
  ...(appUrl
    ? {
        server: {
          url: appUrl,
          cleartext: appUrl.startsWith('http://'),
          allowNavigation: [new URL(appUrl).hostname],
        },
      }
    : {}),
};

export default config;
