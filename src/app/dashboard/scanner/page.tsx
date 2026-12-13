'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowRight,
  Camera,
  Image as ImageIcon,
  QrCode,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Html5Qrcode } from 'html5-qrcode';
import { Capacitor } from '@capacitor/core';
import { Camera as CapacitorCamera } from '@capacitor/camera';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { parseAssetScan } from '@/lib/scanUrl';
import { subscribeMachines } from '@/lib/services/cmmsService';
import type { Machine } from '@/types/cmms';

const SCANNER_ELEMENT_ID = 'geartrack-page-qr-reader';

export default function ScannerPage() {
  const router = useRouter();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [manualInput, setManualInput] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [scannerKey, setScannerKey] = useState(0);
  const [machines, setMachines] = useState<Machine[]>([]);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const unsub = subscribeMachines(setMachines);
    return () => unsub();
  }, []);

  const buildDirectScanHref = (target: { id: string; company: string; href: string }) =>
    `/scan/${encodeURIComponent(target.id)}${target.company ? `?company=${encodeURIComponent(target.company)}` : ''}`;

  useEffect(() => {
    let cancelled = false;
    let handled = false;
    setCameraError(null);
    setCameraActive(false);

    const startCamera = async () => {
      try {
        if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Camera')) {
          const perm = await CapacitorCamera.requestPermissions({ permissions: ['camera'] });
          if (perm.camera === 'denied') {
            if (!cancelled) {
              setCameraError('Camera permission denied. Please allow camera access in Android App Settings.');
            }
            return;
          }
        }

        const container = document.getElementById(SCANNER_ELEMENT_ID);
        if (!container || cancelled) return;

        const scanner = new Html5Qrcode(SCANNER_ELEMENT_ID);
        scannerRef.current = scanner;

        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 10,
            qrbox: { width: 220, height: 220 },
          },
          (decodedText) => {
            if (handled) return;
            try {
              const target = parseAssetScan(decodedText, user?.companySlug);
              handled = true;
              showToast(`Asset scanned: ${target.id}`, 'success');
              const dest = buildDirectScanHref(target);
              void scanner
                .stop()
                .then(() => {
                  try {
                    scanner.clear();
                  } catch {
                    // Ignore cleanup errors
                  }
                })
                .catch(() => {})
                .finally(() => {
                  window.location.assign(dest);
                });
            } catch (error) {
              showToast(
                error instanceof Error ? error.message : 'Invalid asset QR code.',
                'error'
              );
            }
          },
          () => {
            // Non-critical frame scan misses are expected while aiming
          }
        );

        if (!cancelled) {
          setCameraActive(true);
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setCameraError(msg || 'Camera feed unavailable on this device.');
      }
    };

    const timeout = setTimeout(() => {
      void startCamera();
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timeout);
      const activeScanner = scannerRef.current;
      scannerRef.current = null;
      if (activeScanner) {
        activeScanner
          .stop()
          .catch(() => {})
          .finally(() => {
            try {
              activeScanner.clear();
            } catch {
              // Ignore cleanup errors when scanner was never started
            }
          });
      }
    };
  }, [scannerKey, router, showToast, user?.companySlug]);

  const handleImageScan = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    try {
      const tempScanner = scannerRef.current ?? new Html5Qrcode(SCANNER_ELEMENT_ID);
      const decodedText = await tempScanner.scanFile(file, true);
      const target = parseAssetScan(decodedText, user?.companySlug);
      showToast(`Asset scanned: ${target.id}`, 'success');
      window.location.assign(buildDirectScanHref(target));
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : 'Could not read a valid QR code from that image.',
        'error'
      );
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualInput.trim();
    if (!clean) return;
    try {
      const target = parseAssetScan(clean, user?.companySlug);
      window.location.assign(buildDirectScanHref(target));
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : 'Invalid asset ID or QR payload.',
        'error'
      );
    }
  };

  const quickMatches = useMemo(() => {
    const q = manualInput.trim().toLowerCase();
    if (!q) return machines.slice(0, 6);
    return machines
      .filter(
        (m) =>
          m.id.toLowerCase().includes(q) ||
          m.name?.toLowerCase().includes(q) ||
          m.location?.toLowerCase().includes(q) ||
          m.zone?.toLowerCase().includes(q) ||
          m.unit?.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [machines, manualInput]);

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <Camera className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-lg font-extrabold text-slate-900 tracking-tight">
                QR Asset Scanner
              </h1>
              <p className="text-xs text-slate-500">
                Scan a machine QR tag to open repair tickets, PPM tasks, and asset history.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleImageScan}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Scan Image</span>
            </button>
            <button
              type="button"
              onClick={() => setScannerKey((k) => k + 1)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Restart Camera</span>
            </button>
          </div>
        </div>

        <div className="pt-4 space-y-4">
          {cameraError ? (
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 text-center space-y-3">
              <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
              <div className="space-y-1">
                <p className="text-xs font-semibold text-rose-800">{cameraError}</p>
                <p className="text-[11px] text-rose-600">
                  Allow camera access when prompted, or use Scan Image / Machine ID below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setScannerKey((k) => k + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Enable Camera</span>
              </button>
            </div>
          ) : (
            <div className="relative bg-slate-950 rounded-2xl overflow-hidden border border-slate-200 shadow-inner min-h-[260px] flex flex-col justify-center">
              <div id={SCANNER_ELEMENT_ID} key={scannerKey} className="w-full" />
              {!cameraActive && (
                <p className="absolute inset-x-0 bottom-3 text-center text-[11px] text-slate-300 pointer-events-none">
                  Starting rear camera…
                </p>
              )}
            </div>
          )}

          <form onSubmit={handleManualSubmit} className="space-y-2">
            <label
              htmlFor="scanner-manual-id"
              className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider"
            >
              Or Enter Machine ID / QR Code
            </label>
            <div className="flex gap-2">
              <div className="relative flex-1 min-w-0">
                <QrCode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="scanner-manual-id"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="e.g. MAC-SNLS-001 or scan URL"
                  className="w-full pl-9 pr-3 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:bg-white font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={!manualInput.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-bold rounded-xl transition cursor-pointer shrink-0"
              >
                <span>Open</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        </div>
      </div>

      {quickMatches.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-700 uppercase tracking-wider">
            <Search className="w-3.5 h-3.5 text-emerald-600" />
            <span>{manualInput.trim() ? 'Matching Machines' : 'Quick Machine Lookup'}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {quickMatches.map((machine) => (
              <button
                key={machine.id}
                type="button"
                onClick={() => {
                  const target = parseAssetScan(machine.id, user?.companySlug);
                  window.location.assign(buildDirectScanHref(target));
                }}
                className="flex items-center justify-between p-3 rounded-xl border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50/40 text-left transition cursor-pointer group"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold font-mono text-slate-900 truncate">
                    {machine.id}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {machine.name || machine.model}{' '}
                    {machine.location || machine.zone ? `• ${machine.location || machine.zone}` : ''}
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-emerald-600 shrink-0 ml-2" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
