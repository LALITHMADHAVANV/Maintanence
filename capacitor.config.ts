import type { CapacitorConfig } from '@capacitor/cli';

const appUrl =
  process.env.CAPACITOR_SERVER_URL?.trim() || 'https://maintanence-zeta.vercel.app';

const config: CapacitorConfig = {
  appId: 'com.maintenance.module',
  appName: 'Maintenance Module',
  webDir: 'mobile-shell',
  android: {
    allowMixedContent: false,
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
