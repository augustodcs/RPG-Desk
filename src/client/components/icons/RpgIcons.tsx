import React from 'react';

export type DieType = 'd4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20' | 'd100';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  size?: number;
}

/**
 * Official RPG Desk Emblem: Faceted d20 resting on a perspective brass-trimmed tactical desk.
 */
export function RpgDeskLogo({ size = 40, className, ...props }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 256 256"
      width={size}
      height={size}
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <defs>
        <linearGradient id="rpgd-bg" x1="24" y1="16" x2="232" y2="240" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1A1E29" />
          <stop offset="55%" stopColor="#11141C" />
          <stop offset="100%" stopColor="#0B0D13" />
        </linearGradient>
        <radialGradient id="rpgd-glow" cx="128" cy="108" r="88" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F59E0B" stopOpacity="0.34" />
          <stop offset="55%" stopColor="#D97706" stopOpacity="0.10" />
          <stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="rpgd-desk" x1="128" y1="146" x2="128" y2="210" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#272D3D" />
          <stop offset="100%" stopColor="#161A24" />
        </linearGradient>
        <linearGradient id="rpgd-brass" x1="36" y1="204" x2="220" y2="222" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#78350F" />
          <stop offset="30%" stopColor="#B45309" />
          <stop offset="50%" stopColor="#F59E0B" />
          <stop offset="70%" stopColor="#B45309" />
          <stop offset="100%" stopColor="#78350F" />
        </linearGradient>
        <linearGradient id="rpgd-d20-center" x1="128" y1="68" x2="128" y2="148" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FBBF24" />
          <stop offset="50%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#B45309" />
        </linearGradient>
      </defs>

      <rect x="12" y="12" width="232" height="232" rx="52" fill="url(#rpgd-bg)" stroke="#2E364A" strokeWidth="4" />
      <rect x="20" y="20" width="216" height="216" rx="45" stroke="#F59E0B" strokeOpacity="0.2" strokeWidth="1.5" />
      <circle cx="128" cy="112" r="86" fill="url(#rpgd-glow)" />

      {/* Tactical Desk */}
      <path d="M60 150 H196 L224 198 H32 L60 150 Z" fill="url(#rpgd-desk)" stroke="#475569" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M94 150 L80 198 M128 150 V198 M162 150 L176 198" stroke="#94A3B8" strokeOpacity="0.22" strokeWidth="1.5" />
      <path d="M51 165 H205 M42 181 H214" stroke="#94A3B8" strokeOpacity="0.22" strokeWidth="1.5" />
      <ellipse cx="128" cy="172" rx="46" ry="11" fill="#06080D" fillOpacity="0.72" />
      <path
        d="M32 198 H224 L218 214 C216.5 217.5 213 219.5 209 219.5 H47 C43 219.5 39.5 217.5 38 214 L32 198 Z"
        fill="url(#rpgd-brass)"
        stroke="#FDE68A"
        strokeOpacity="0.45"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="52" cy="208.5" r="3" fill="#FEF3C7" />
      <circle cx="204" cy="208.5" r="3" fill="#FEF3C7" />

      {/* Faceted d20 */}
      <g stroke="#FEF3C7" strokeWidth="2.4" strokeLinejoin="round">
        <polygon points="128,36 95,84 161,84" fill="#FDE68A" />
        <polygon points="128,36 68,71 95,84" fill="#F59E0B" />
        <polygon points="128,36 161,84 188,71" fill="#D97706" />
        <polygon points="68,71 68,139 95,84" fill="#D97706" />
        <polygon points="188,71 161,84 188,139" fill="#92400E" />
        <polygon points="68,139 128,141 95,84" fill="#B45309" />
        <polygon points="188,139 161,84 128,141" fill="#78350F" />
        <polygon points="68,139 128,174 128,141" fill="#78350F" />
        <polygon points="188,139 128,141 128,174" fill="#5B2507" />
        <polygon points="95,84 161,84 128,141" fill="url(#rpgd-d20-center)" />
      </g>
      <text
        x="128"
        y="112"
        textAnchor="middle"
        fill="#11141C"
        fontFamily="Cinzel Variable, Georgia, serif"
        fontWeight="900"
        fontSize="23"
      >
        20
      </text>
    </svg>
  );
}

/**
 * Geometric Polyhedral RPG Die Vector Icons (d4, d6, d8, d10, d12, d20, d100)
 */
export function DiceIcon({ die, size = 20, className, ...props }: IconProps & { die: DieType }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...props}
    >
      {die === 'd4' && (
        <>
          <polygon points="12,3 21,19 3,19" />
          <line x1="12" y1="3" x2="12" y2="19" opacity="0.55" />
        </>
      )}
      {die === 'd6' && (
        <>
          <path d="M12 2.5 L20 7 V17 L12 21.5 L4 17 V7 Z" />
          <path d="M4 7 L12 11.5 L20 7 M12 11.5 V21.5" opacity="0.6" />
        </>
      )}
      {die === 'd8' && (
        <>
          <polygon points="12,2 21,12 12,22 3,12" />
          <line x1="3" y1="12" x2="21" y2="12" opacity="0.6" />
          <line x1="12" y1="2" x2="12" y2="22" opacity="0.45" />
        </>
      )}
      {die === 'd10' && (
        <>
          <polygon points="12,2 20.5,11 12,22 3.5,11" />
          <polyline points="3.5,11 12,14.5 20.5,11" opacity="0.65" />
          <line x1="12" y1="2" x2="12" y2="14.5" opacity="0.55" />
        </>
      )}
      {die === 'd12' && (
        <>
          <polygon points="12,2 19.5,6.5 21.5,14.5 16.5,21 7.5,21 2.5,14.5 4.5,6.5" />
          <polygon points="12,7 16.5,10.5 14.8,15.8 9.2,15.8 7.5,10.5" opacity="0.65" />
        </>
      )}
      {die === 'd20' && (
        <>
          <polygon points="12,2 20.5,7 20.5,17 12,22 3.5,17 3.5,7" />
          <polygon points="7.5,8.5 16.5,8.5 12,16.5" opacity="0.75" />
          <path d="M12 2 L7.5 8.5 M12 2 L16.5 8.5 M3.5 7 L7.5 8.5 M20.5 7 L16.5 8.5 M3.5 17 L12 16.5 M20.5 17 L12 16.5 M12 16.5 V22" opacity="0.45" />
        </>
      )}
      {die === 'd100' && (
        <>
          <polygon points="8.5,4 14.5,11 8.5,20 2.5,11" />
          <polygon points="16.5,5.5 21.5,11.5 16.5,19 12.5,13.5" opacity="0.8" />
        </>
      )}
    </svg>
  );
}
