import { useId } from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

/**
 * Form2Cal brand logo (vector rendering matching public/logo.svg & public/icon/*.png).
 */
export function BrandLogo({ size = 26, className }: IconProps) {
  const uid = useId().replace(/:/g, '');
  const arrowId = `f2c-arrow-${uid}`;
  const calId = `f2c-cal-${uid}`;
  const barId = `f2c-bar-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={arrowId} x1="48" y1="32" x2="96" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B63F6" />
          <stop offset="55%" stopColor="#22B8FF" />
          <stop offset="100%" stopColor="#3AF4FF" />
        </linearGradient>
        <linearGradient id={calId} x1="62" y1="54" x2="112" y2="106" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3D72FF" />
          <stop offset="50%" stopColor="#239BFF" />
          <stop offset="100%" stopColor="#21C6FF" />
        </linearGradient>
        <linearGradient id={barId} x1="34" y1="52" x2="54" y2="78" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5B5CEB" />
          <stop offset="100%" stopColor="#5376F8" />
        </linearGradient>
      </defs>
      <rect width="128" height="128" rx="30" fill="#0E1535" />
      <path
        d="M24 30C24 25.5817 27.5817 22 32 22H46L60 36V76C60 80.4183 56.4183 84 52 84H32C27.5817 84 24 80.4183 24 76V30Z"
        fill="#F8FAFF"
      />
      <path d="M46 22L60 36H50C47.7909 36 46 34.2091 46 32V22Z" fill="#8B8FF8" />
      <circle cx="32.5" cy="49" r="3.4" fill="#5947D9" />
      <rect x="39" y="46.2" width="15" height="5.6" rx="2.8" fill={`url(#${barId})`} />
      <circle cx="32.5" cy="60.5" r="3.4" fill="#5947D9" />
      <rect x="39" y="57.7" width="15" height="5.6" rx="2.8" fill={`url(#${barId})`} />
      <circle cx="32.5" cy="72" r="3.4" fill="#5947D9" />
      <rect x="39" y="69.2" width="11.5" height="5.6" rx="2.8" fill={`url(#${barId})`} />
      <path
        d="M52 29C67 18 89 24 95 44"
        stroke={`url(#${arrowId})`}
        strokeWidth="8.5"
        strokeLinecap="round"
      />
      <path
        d="M84 40.5L96.2 46.5L101.2 34"
        stroke="#38F2FF"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="64" y="54" width="44" height="50" rx="10" fill={`url(#${calId})`} />
      <rect x="68" y="68" width="36" height="31.5" rx="5.5" fill="#F8FAFF" />
      <rect
        x="74"
        y="48"
        width="6"
        height="12"
        rx="3"
        fill="#F8FAFF"
        stroke="#0E1535"
        strokeWidth="2"
      />
      <rect
        x="92"
        y="48"
        width="6"
        height="12"
        rx="3"
        fill="#F8FAFF"
        stroke="#0E1535"
        strokeWidth="2"
      />
      <rect x="72" y="72.5" width="7.5" height="7.5" rx="1.8" fill="#A5B8F6" />
      <rect x="82.2" y="72.5" width="7.5" height="7.5" rx="1.8" fill="#A5B8F6" />
      <rect x="92.4" y="72.5" width="7.5" height="7.5" rx="1.8" fill="#BCD6FA" />
      <rect x="72" y="83" width="7.5" height="7.5" rx="1.8" fill="#A5B8F6" />
      <rect x="82.2" y="83" width="7.5" height="7.5" rx="1.8" fill="#A5B8F6" />
      <path
        d="M90.5 89.2L94.4 93L101.5 84.5"
        stroke="#2563EB"
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Google Calendar icon (multicolor 4-corner frame + "31").
 */
export function GoogleCalendarIcon({ size = 20, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* Top & left blue bar */}
      <path d="M12 6H36V15H15V36H6V12C6 8.686 8.686 6 12 6Z" fill="#4285F4" />
      {/* Top-right dark blue corner */}
      <path d="M36 6H38C40.209 6 42 7.791 42 10V15H36V6Z" fill="#1967D2" />
      {/* Right yellow bar */}
      <path d="M36 15H42V33H36V15Z" fill="#FBBC04" />
      {/* Bottom-left green corner */}
      <path d="M6 33H15V42H10C7.791 42 6 40.209 6 38V33Z" fill="#188038" />
      {/* Bottom green bar */}
      <path d="M15 36H33V42H15V36Z" fill="#34A853" />
      {/* Bottom-right red folded corner */}
      <path d="M33 33H42L33 42V33Z" fill="#EA4335" />
      {/* Clean white center */}
      <rect x="13" y="13" width="22" height="22" rx="1.5" fill="#FFFFFF" />
      {/* Crisp "31" */}
      <text
        x="24"
        y="29.5"
        textAnchor="middle"
        fill="#1A73E8"
        fontFamily="Inter, Arial, sans-serif"
        fontSize="15.5"
        fontWeight="700"
        letterSpacing="-0.5"
      >
        31
      </text>
    </svg>
  );
}

/**
 * Microsoft Outlook Calendar 2026 icon (icy-blue top fold + sculpted azure "31" card).
 */
export function OutlookCalendarIcon({ size = 20, className }: IconProps) {
  const uid = useId().replace(/:/g, '');
  const topGradId = `ms-cal-top-${uid}`;
  const bodyGradId = `ms-cal-body-${uid}`;
  const bottomGradId = `ms-cal-bot-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={topGradId} x1="10" y1="2" x2="38" y2="10" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#CBE8FF" />
          <stop offset="100%" stopColor="#B8E0FF" />
        </linearGradient>
        <linearGradient id={bodyGradId} x1="24" y1="6" x2="24" y2="45" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#699BFF" />
          <stop offset="48%" stopColor="#4A92FA" />
          <stop offset="100%" stopColor="#2684FA" />
        </linearGradient>
        <linearGradient id={bottomGradId} x1="24" y1="25" x2="24" y2="45" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#358AF9" />
          <stop offset="100%" stopColor="#207CF7" />
        </linearGradient>
      </defs>
      {/* Top icy-blue page peek */}
      <path
        d="M11 8C11 4.686 13.686 2 17 2H31C34.314 2 37 4.686 37 8V11H11V8Z"
        fill={`url(#${topGradId})`}
      />
      {/* Sculpted 2026 Outlook Calendar body with subtle waist */}
      <path
        d="M12 6H36C40.5 6 43.5 9.2 43.2 14.2C42.9 19.5 41.8 23.2 41.8 26C41.8 28.8 42.9 32.5 43.2 37.8C43.5 42.8 40.5 46 36 46H12C7.5 46 4.5 42.8 4.8 37.8C5.1 32.5 6.2 28.8 6.2 26C6.2 23.2 5.1 19.5 4.8 14.2C4.5 9.2 7.5 6 12 6Z"
        fill={`url(#${bodyGradId})`}
      />
      {/* Subtle lower half crease shading */}
      <path
        d="M6.2 26C6.2 28.8 5.1 32.5 4.8 37.8C4.5 42.8 7.5 46 12 46H36C40.5 46 43.5 42.8 43.2 37.8C42.9 32.5 41.8 28.8 41.8 26H6.2Z"
        fill={`url(#${bottomGradId})`}
        opacity="0.72"
      />
      {/* Bold white "31" */}
      <text
        x="24"
        y="33.5"
        textAnchor="middle"
        fill="#FFFFFF"
        fontFamily="Inter, 'Segoe UI', Arial, sans-serif"
        fontSize="21.5"
        fontWeight="600"
        letterSpacing="-0.8"
      >
        31
      </text>
    </svg>
  );
}
