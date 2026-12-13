import { GearTrackLogo } from './GearTrackLogo';

const SIZE_MAP = {
  sm: 24,
  md: 32,
  lg: 40,
  xl: 60,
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
    <div role="status" aria-label={label} className="flex min-h-[50vh] items-center justify-center">
      <LoadingWaveMark size="xl" />
    </div>
  );
}
