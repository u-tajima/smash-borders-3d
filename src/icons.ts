import { FacilityType, UnitType } from './types';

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
};

export function getUnitSvg(type: UnitType): string {
  switch (type) {
    case 'tank':
      return `<svg viewBox="0 0 40 40" fill="none">
        <polygon points="20,27 34,31 20,36 6,31" fill="rgba(245,158,11,0.28)" stroke="#f59e0b" stroke-width="1.8"/>
        <path d="M11 10h18v11c0 6-9 10-9 10s-9-4-9-10V10z" fill="currentColor" fill-opacity="0.9" stroke="#fff" stroke-width="1.7"/>
      </svg>`;
    case 'power':
      return `<svg viewBox="0 0 40 40" fill="none">
        <ellipse cx="20" cy="31" rx="15" ry="5" fill="rgba(239,68,68,0.28)" stroke="#ef4444" stroke-width="1.8"/>
        <circle cx="20" cy="19" r="10.5" fill="currentColor" fill-opacity="0.88" stroke="#fff" stroke-width="1.6"/>
      </svg>`;
    case 'sniper':
      return `<svg viewBox="0 0 40 40" fill="none">
        <rect x="17" y="2" width="6" height="20" rx="2" fill="rgba(52,211,153,0.35)" stroke="#34d399" stroke-width="1.4"/>
        <rect x="13" y="17" width="14" height="16" rx="5" fill="currentColor" fill-opacity="0.88" stroke="#fff" stroke-width="1.6"/>
      </svg>`;
    case 'tricker':
      return `<svg viewBox="0 0 40 40" fill="none">
        <ellipse cx="20" cy="11" rx="14" ry="5" fill="rgba(59,130,246,0.22)" stroke="#60a5fa" stroke-width="2"/>
        <polygon points="20,17 28,26 20,35 12,26" fill="currentColor" fill-opacity="0.9" stroke="#fff" stroke-width="1.6"/>
      </svg>`;
  }
}

export function getFacilitySvg(type: FacilityType): string {
  switch (type) {
    case 'hq':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="8" y="14" width="28" height="22" rx="3" fill="#1e293b" stroke="#fde047" stroke-width="2"/>
        <circle cx="22" cy="24" r="6.5" fill="#fde047"/>
        <path d="M15 14V9h14v5" stroke="#fde047" stroke-width="2"/>
      </svg>`;
    case 'bumper':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="9" y="8" width="26" height="28" rx="2" fill="#27272a" stroke="#52525b" stroke-width="1.6"/>
        <rect x="9" y="29" width="26" height="7" rx="1" fill="#00ffa3"/>
        <path d="M16 24l6-5 6 5" stroke="#00ffa3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'accel':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="8" y="8" width="28" height="28" rx="3" fill="rgba(250,204,21,0.14)" stroke="#facc15" stroke-width="1.8"/>
        <path d="M15 29l7-6 7 6M15 21l7-6 7 6" stroke="#facc15" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'jumppad':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="9" y="24" width="26" height="11" rx="2" fill="rgba(56,189,248,0.28)" stroke="#38bdf8" stroke-width="1.8"/>
        <path d="M22 23V9m-5 5l5-5 5 5" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>`;
    case 'spike':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="10" y="13" width="24" height="22" rx="2" fill="rgba(239,68,68,0.38)" stroke="#ef4444" stroke-width="2"/>
        <path d="M16 13l3-6 3 6m4 0l3-6 3 6" stroke="#fca5a5" stroke-width="1.8" stroke-linejoin="round"/>
      </svg>`;
    case 'block':
      return `<svg viewBox="0 0 44 44" fill="none">
        <rect x="7" y="9" width="30" height="26" rx="2" fill="#334155" stroke="#94a3b8" stroke-width="1.8"/>
        <line x1="22" y1="9" x2="22" y2="35" stroke="#64748b" stroke-width="1.4"/>
        <line x1="7" y1="22" x2="37" y2="22" stroke="#64748b" stroke-width="1.4"/>
      </svg>`;
  }
}
