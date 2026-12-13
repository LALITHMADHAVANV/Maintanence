export function GearTrackLogo({
  size = 28,
  className = '',
  spinning = false,
}: {
  size?: number;
  className?: string;
  spinning?: boolean;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M32 4C19.85 4 10 13.85 10 26c0 12.5 13.5 25.5 22 35 8.5-9.5 22-22.5 22-35C54 13.85 44.15 4 32 4Z"
        fill="#161c2d"
      />
      <path
        d="M20.5 18.5V14.5H24.5M39.5 14.5H43.5V18.5M20.5 33.5V37.5H24.5M39.5 37.5H43.5V33.5"
        stroke="#10b981"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        className={spinning ? 'gear-track-logo-gear' : undefined}
        d="M41.08 23.97L44.08 24.30L44.08 27.70L41.08 28.03L39.85 30.98L41.75 33.34L39.34 35.75L36.98 33.85L34.03 35.08L33.70 38.08L30.30 38.08L29.97 35.08L27.02 33.85L24.66 35.75L22.25 33.34L24.15 30.98L22.92 28.03L19.92 27.70L19.92 24.30L22.92 23.97L24.15 21.02L22.25 18.66L24.66 16.25L27.02 18.15L29.97 16.92L30.30 13.92L33.70 13.92L34.03 16.92L36.98 18.15L39.34 16.25L41.75 18.66L39.85 21.02Z"
        fill="#ffffff"
      />
      <circle cx="32" cy="26" r="5.8" fill="#161c2d" />
      <path
        d="M34.8 22.8a2.4 2.4 0 0 0-3.2 2.9l-2.7 2.7a.85.85 0 0 0 1.2 1.2l2.7-2.7a2.4 2.4 0 0 0 2.9-3.2l-1.3 1.3-1-.3-.3-1 1.3-1.3Z"
        fill="#10b981"
      />
    </svg>
  );
}

