import { useId } from 'react';

/** Gold ring, crescent and wolf head. The name of the app stands next to it in text. */
export function Logo({ className }: { className: string }) {
  const glow = useId();
  return (
    <svg className={className} viewBox="0 0 120 120" aria-hidden="true">
      <defs>
        <radialGradient id={glow}>
          <stop offset=".55" stopColor="#f5b942" stopOpacity=".35" />
          <stop offset="1" stopColor="#f5b942" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="60" cy="60" r="60" fill={`url(#${glow})`} />
      <circle cx="60" cy="60" r="47" fill="#0d1322" stroke="#f5b942" strokeWidth="2.5" />
      <path d="M75 18a32 32 0 1 0 22 52 27 27 0 0 1-22-52z" fill="#f5b942" />
      <path
        d="M30 34l19 17h22l19-17-3 33 7 12-20 10-9 16h-10l-9-16-20-10 7-12z"
        fill="#1b2436"
        stroke="#e11d48"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path d="M42 66l13 5-9 4zM78 66l-13 5 9 4z" fill="#fb7185" />
      <path d="M54 92h12l-6 7z" fill="#f5b942" />
    </svg>
  );
}
