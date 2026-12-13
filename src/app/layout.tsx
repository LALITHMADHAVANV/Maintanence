import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';
import { AuthProvider } from '@/context/AuthContext';
import { ToastProvider } from '@/context/ToastContext';
import { NavProvider } from '@/context/NavContext';
import { AppDataLoading } from '@/components/layout/AppDataLoading';
import { NativePushRegistration } from '@/components/native/NativePushRegistration';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export const metadata: Metadata = {
  title: 'GEAR TRACK',
  description: 'Garment Factory Maintenance & Asset Management Suite (Next.js 16, MongoDB & QR Tooling)',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="plant-command min-h-full flex flex-col bg-slate-100 text-slate-800">
        <AppDataLoading>
        <AuthProvider>
          <NavProvider>
            <ToastProvider>
              <NativePushRegistration />
              {children}
            </ToastProvider>
          </NavProvider>
        </AuthProvider>
        </AppDataLoading>
      </body>
    </html>
  );
}
