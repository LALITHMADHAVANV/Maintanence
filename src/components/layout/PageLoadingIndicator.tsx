import { GearTrackLogo } from './GearTrackLogo';

const SIZE_MAP = {
  sm: 26,
  md: 36,
  lg: 48,
  xl: 82,
} as const;

export function LoadingWaveMark({ size = 'xl' }: { size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  return (
    <span aria-hidden="true" className={`loading-wave-mark loading-wave-mark-${size}`}>
      <span className="loading-wave-cube">
        <GearTrackLogo size={SIZE_MAP[size]} spinning />
      </span>
    </span>
  );
}

export function LoadingWaveIcon({ className = '' }: { className?: string }) {
  return <GearTrackLogo size={22} spinning className={`loading-wave-inline ${className}`} />;
}

export function PageLoadingIndicator({ label = 'Loading page…' }: { label?: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="flex min-h-[70dvh] w-full items-center justify-center p-6"
    >
      <LoadingWaveMark size="xl" />
    </div>
  );
}
