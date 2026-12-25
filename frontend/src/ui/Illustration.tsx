/* The eleven illustrations. Theme-neutral, drawn here because the asset pack was not supplied. */
import type { ReactNode } from 'react';

const line = {
  fill: 'none',
  stroke: '#1d766f',
  strokeWidth: 2.2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;
const paper = { fill: '#fff', stroke: '#9fbcbc', strokeWidth: 1.8 } as const;
const bar = (x: number, y: number, w: number, c = '#c2d3d3') => (
  <rect x={x} y={y} width={w} height="4" rx="2" fill={c} />
);
const servers = (
  <>
    <rect x="34" y="34" width="52" height="20" rx="6" {...paper} />
    <rect x="34" y="60" width="52" height="20" rx="6" {...paper} />
    <circle cx="44" cy="44" r="3" fill="#2ea067" />
    <circle cx="44" cy="70" r="3" fill="#d9485f" />
    {bar(52, 42, 24)}
    {bar(52, 68, 18)}
  </>
);
const warning = (
  <g transform="translate(76 66)">
    <path d="M12 2 23 21H1Z" fill="#ffe0e3" stroke="#d9485f" strokeWidth="1.8" strokeLinejoin="round" />
    <path d="M12 9v5M12 17.500v.1" stroke="#9a2536" strokeWidth="2" strokeLinecap="round" />
  </g>
);

const art = {
  list: (
    <>
      <rect x="38" y="28" width="44" height="60" rx="8" {...paper} />
      <rect x="49" y="22" width="22" height="11" rx="4" fill="#2a9a91" />
      {[44, 57, 70].map((y, i) => (
        <g key={y}>
          <circle
            cx="48"
            cy={y + 2}
            r="3.500"
            fill="none"
            stroke={['#2ea067', '#e09d1e', '#c2d3d3'][i]}
            strokeWidth="1.800"
          />
          {bar(56, y, 18)}
        </g>
      ))}
    </>
  ),
  search: (
    <>
      <circle cx="55" cy="54" r="20" {...line} fill="#fff" />
      <path
        d="M50 49a5.500 5.500 0 1 1 7.500 5.200c-1.700.8-2.500 1.800-2.500 3.800M55 64v.1M70 69l14 14"
        {...line}
        strokeWidth={3}
      />
    </>
  ),
  inbox: (
    <>
      <path d="M32 62 40 44h40l8 18v20a5 5 0 0 1-5 5H37a5 5 0 0 1-5-5Z" {...paper} />
      <path d="M32 62h17c2 7 20 7 22 0h17" {...paper} />
      <circle cx="60" cy="32" r="10" fill="#fff" stroke="#1d766f" strokeWidth="2" />
      <path d="m55.500 32 3 3 6-6" {...line} />
    </>
  ),
  bell: (
    <>
      <path d="M42 74c5-5 5-10 5-18a13 13 0 0 1 26 0c0 8 0 13 5 18Z" {...paper} />
      <path d="M55 80a5.500 5.500 0 0 0 10 0" {...line} />
    </>
  ),
  offline: (
    <>
      <path d="M42 78a14 14 0 0 1-1-28 20 20 0 0 1 38-3 15.500 15.500 0 0 1 0 31Z" {...paper} />
      <path d="M50 62a15 15 0 0 1 20 0M55 68a8 8 0 0 1 10 0M60 73v.1" {...line} />
      <path d="m44 42 34 38" stroke="#d9485f" strokeWidth="3" strokeLinecap="round" />
    </>
  ),
  error: (
    <>
      {servers}
      {warning}
    </>
  ),
  conflict: (
    <>
      <rect x="30" y="34" width="34" height="44" rx="6" {...paper} />
      <rect x="56" y="42" width="34" height="44" rx="6" {...paper} stroke="#7c65e0" />
      {bar(37, 44, 14)}
      {bar(37, 53, 14)}
      {bar(64, 54, 18, '#cabfff')}
      {bar(64, 63, 14, '#cabfff')}
    </>
  ),
  blocked: (
    <>
      <path d="M60 28c8 6 16 8 24 8v18c0 16-11 26-24 32-13-6-24-16-24-32V36c8 0 16-2 24-8Z" {...paper} />
      <path d="m51 47 18 18M69 47 51 65" stroke="#d9485f" strokeWidth="3" strokeLinecap="round" />
    </>
  ),
  missing: (
    <>
      <rect x="30" y="34" width="60" height="46" rx="8" {...paper} />
      <path d="M30 46h60" stroke="#9fbcbc" strokeWidth="1.800" />
      <path d="M50 58v.1M70 58v.1M52 70c4-4 12-4 16 0" {...line} strokeWidth={3} />
    </>
  ),
  success: (
    <>
      <circle cx="60" cy="58" r="24" {...paper} />
      <path d="m49 58 8 8 15-16" {...line} strokeWidth={4} stroke="#2ea067" />
    </>
  ),
  folder: (
    <>
      <path d="M32 44a5 5 0 0 1 5-5h14l6 7h26a5 5 0 0 1 5 5v28a5 5 0 0 1-5 5H37a5 5 0 0 1-5-5Z" {...paper} />
      <path d="M60 56v16M52 64h16" {...line} />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type Art = keyof typeof art;
export function Illustration({ name, size = 110 }: { name: Art; size?: number }) {
  return (
    <svg viewBox="0 0 120 112" width={size} height={size * 0.93} aria-hidden="true">
      <circle cx="60" cy="58" r="42" fill="#bde9e4" opacity=".55" />
      <circle cx="104" cy="28" r="6" fill="#f3c56b" opacity=".6" />
      <circle cx="16" cy="88" r="4.500" fill="#9fbcbc" opacity=".6" />
      <path d="M17 34v6M14 37h6" stroke="#1d766f" strokeWidth="1.500" strokeLinecap="round" opacity=".6" />
      {art[name]}
    </svg>
  );
}
