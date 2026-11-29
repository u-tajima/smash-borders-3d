import { FacilityType, UnitType } from './types';

export function getHeroBannerUrl(): string {
  return `${import.meta.env.BASE_URL}assets/hero-banner.jpg`;
}

export function getUnitPortraitUrl(type: UnitType): string {
  return `${import.meta.env.BASE_URL}assets/unit-${type}.jpg`;
}

export function getUnitAvatarHtml(type: UnitType, cls = 'unit-portrait-img'): string {
  return `<img class="${cls}" src="${getUnitPortraitUrl(type)}" alt="${type.toUpperCase()}" loading="eager" decoding="async" />`;
}

export const ICONS = {
  rotateLeft: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>`,
  rotateRight: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
  cameraReset: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`,
  resetMatch: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/></svg>`,
  trophy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
  smash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  wait: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 15"/></svg>`,
  editMap: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>`,
  erase: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>`,
  tabMap: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>`,
  tabChara: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 4v5c0 5-3.5 8.2-7 9.5C8.5 20.2 5 17 5 12V7l7-4z"/><circle cx="12" cy="11" r="2.6"/></svg>`,
  tabStory: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15 8.5 22 9.3 17 14 18.3 21 12 17.6 5.7 21 7 14 2 9.3 9 8.5 12 2"/></svg>`,
  tabOnline: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14.5 14.5 0 0 1 0 18 14.5 14.5 0 0 1 0-18"/></svg>`,
  tabLocal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="3.5"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a3.5 3.5 0 0 1 0 6.75"/></svg>`,
  climb: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19h4v-4h4v-4h4V7h4"/><polyline points="7 8 12 3 17 8"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>`,
  starFill: `<svg viewBox="0 0 20 20" fill="currentColor"><polygon points="10 1.5 12.6 6.8 18.5 7.6 14.2 11.7 15.3 17.6 10 14.8 4.7 17.6 5.8 11.7 1.5 7.6 7.4 6.8 10 1.5"/></svg>`,
  retreat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`,
};

export function getUnknownFacilitySvg(is2x2: boolean): string {
  if (is2x2) {
    return `<svg viewBox="0 0 64 64" fill="none">
      <rect x="4" y="4" width="56" height="56" rx="8" fill="#0f1c36" stroke="#38bdf8" stroke-width="2.2" stroke-dasharray="6 3"/>
      <rect x="10" y="10" width="44" height="44" rx="5" fill="rgba(56,189,248,0.1)" stroke="rgba(125,211,252,0.35)" stroke-width="1.2"/>
      <path d="M24.5 24.5a7.5 7.5 0 1 1 11.4 6.5c-2.3 1.4-3.7 2.8-3.7 5.5v1.5" stroke="#e0f2fe" stroke-width="4" stroke-linecap="round"/>
      <circle cx="32.2" cy="46" r="2.8" fill="#38bdf8"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 44 44" fill="none">
    <rect x="4" y="4" width="36" height="36" rx="6" fill="#0f1c36" stroke="#38bdf8" stroke-width="2" stroke-dasharray="4 3"/>
    <path d="M17.2 17a5 5 0 1 1 7.6 4.3c-1.5 1-2.4 1.9-2.4 3.7v1" stroke="#e0f2fe" stroke-width="3" stroke-linecap="round"/>
    <circle cx="22.4" cy="31.8" r="2.1" fill="#38bdf8"/>
  </svg>`;
}

export function getUnitSvg(type: UnitType): string {
  switch (type) {
    case 'tank':
      return `<svg viewBox="0 0 40 40" fill="none">
        <polygon points="20,27 34,31 20,36 6,31" fill="rgba(245,158,11,0.28)" stroke="#f59e0b" stroke-width="1.8"/>
        <path d="M11 10h18v11c0 6-9 10-9 10s-9-4-9-10V10z" fill="currentColor" fill-opacity="0.92" stroke="#fff" stroke-width="1.7"/>
      </svg>`;
    case 'power':
      return `<svg viewBox="0 0 40 40" fill="none">
        <ellipse cx="20" cy="31" rx="15" ry="5" fill="rgba(239,68,68,0.28)" stroke="#ef4444" stroke-width="1.8"/>
        <circle cx="20" cy="19" r="10.5" fill="currentColor" fill-opacity="0.9" stroke="#fff" stroke-width="1.6"/>
      </svg>`;
    case 'sniper':
      return `<svg viewBox="0 0 40 40" fill="none">
        <rect x="17" y="2" width="6" height="20" rx="2" fill="rgba(52,211,153,0.38)" stroke="#34d399" stroke-width="1.5"/>
        <rect x="13" y="17" width="14" height="16" rx="5" fill="currentColor" fill-opacity="0.9" stroke="#fff" stroke-width="1.6"/>
      </svg>`;
    case 'tricker':
      return `<svg viewBox="0 0 40 40" fill="none">
        <ellipse cx="20" cy="11" rx="14" ry="5" fill="rgba(59,130,246,0.24)" stroke="#60a5fa" stroke-width="2"/>
        <polygon points="20,17 28,26 20,35 12,26" fill="currentColor" fill-opacity="0.92" stroke="#fff" stroke-width="1.6"/>
      </svg>`;
  }
}

export function getFacilitySvg(type: FacilityType): string {
  switch (type) {
    case 'hq':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="5" y="5" width="34" height="34" rx="5" fill="#172554" stroke="#fde047" stroke-width="2.4"/>
        <rect x="8" y="8" width="6" height="6" rx="1.5" fill="#fde047"/>
        <rect x="30" y="8" width="6" height="6" rx="1.5" fill="#fde047"/>
        <rect x="8" y="30" width="6" height="6" rx="1.5" fill="#fde047"/>
        <rect x="30" y="30" width="6" height="6" rx="1.5" fill="#fde047"/>
        <circle cx="22" cy="22" r="9.5" stroke="#38bdf8" stroke-width="2.2" fill="rgba(56,189,248,0.18)"/>
        <polygon points="22,14.5 29.5,22 22,29.5 14.5,22" fill="#fde047"/>
      </svg>`;
    case 'block':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="5" y="5" width="34" height="34" rx="4" fill="#475569" stroke="#e2e8f0" stroke-width="2.2"/>
        <circle cx="22" cy="22" r="10.5" stroke="#fde047" stroke-width="1.8" fill="rgba(15,23,42,0.35)"/>
        <path d="M18 16v12M26 16v12M18 22h8" stroke="#fef08a" stroke-width="2.6" stroke-linecap="round"/>
      </svg>`;
    case 'tower':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="6" y="6" width="32" height="32" rx="4" fill="#0c2d48" stroke="#38bdf8" stroke-width="2.4"/>
        <circle cx="22" cy="22" r="10" stroke="#7dd3fc" stroke-width="2" fill="rgba(56,189,248,0.16)"/>
        <circle cx="22" cy="22" r="3.2" fill="#34d399"/>
        <path d="M22 9v6M22 29v6M9 22h6M29 22h6" stroke="#34d399" stroke-width="2.4" stroke-linecap="round"/>
      </svg>`;
    case 'bumper':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="6" y="8" width="32" height="29" rx="4" fill="#1e293b" stroke="#64748b" stroke-width="1.8"/>
        <rect x="5" y="6" width="34" height="9" rx="3" fill="#00ffa3" stroke="#ecfdf5" stroke-width="1.2"/>
        <path d="M14 27l8-7 8 7" stroke="#00ffa3" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M16 33l6-5 6 5" stroke="#6ee7b7" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'springtrap':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="5" y="5" width="34" height="34" rx="5" fill="rgba(159,18,57,0.45)" stroke="#f43f5e" stroke-width="2.2" stroke-dasharray="5 2.5"/>
        <path d="M13 33h18M14 28.5l16-3M14 24l16-3" stroke="#e2e8f0" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M22 20V9m-6 6l6-6 6 6" stroke="#fef08a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'accel':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="6" y="5" width="32" height="34" rx="4" fill="#0f172a" stroke="#facc15" stroke-width="2.2"/>
        <path d="M13 32l9-6.5 9 6.5M13 24l9-6.5 9 6.5M13 16l9-6.5 9 6.5" stroke="#fde047" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'jumppad':
      return `<svg viewBox="0 0 44 44" fill="none">
        <circle cx="22" cy="22" r="16" fill="rgba(2,132,199,0.42)" stroke="#38bdf8" stroke-width="2.4"/>
        <circle cx="22" cy="22" r="10.5" stroke="#bae6fd" stroke-width="1.6" stroke-dasharray="3 2"/>
        <path d="M15 26l7-7 7 7M15 19l7-7 7 7" stroke="#f0f9ff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'spike':
      return `<svg viewBox="0 0 44 44" fill="none">
        <polygon points="22,4 26,13 36,8 31,18 40,22 31,26 36,36 26,31 22,40 18,31 8,36 13,26 4,22 13,18 8,8 18,13" fill="#dc2626" stroke="#fca5a5" stroke-width="1.8" stroke-linejoin="round"/>
        <circle cx="22" cy="22" r="5.5" fill="#fef08a" stroke="#7f1d1d" stroke-width="1.6"/>
      </svg>`;
  }
}
