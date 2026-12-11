import type { ElementType } from '../api';

interface IconProps {
  className?: string;
}

const base = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
};

export function IconBrand({ className }: IconProps) {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="5" fill="#0284c7" />
      <circle cx="7.5" cy="12" r="2" fill="#fff" />
      <circle cx="16.5" cy="7.5" r="1.75" fill="#bae6fd" />
      <circle cx="16.5" cy="16.5" r="1.75" fill="#bae6fd" />
      <path d="M9.5 12h2.2l3-4.5M11.7 12l3 4.5" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconSelect({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M5 3l14 7.5-6.2 1.8-2.3 6.2z" />
    </svg>
  );
}

export function IconElement({ type, className }: { type: ElementType; className?: string }) {
  switch (type) {
    case 'NODO':
      return (
        <svg {...base} className={className}>
          <rect x="4" y="3" width="16" height="7" rx="1.5" />
          <rect x="4" y="14" width="16" height="7" rx="1.5" />
          <path d="M8 6.5h.01M8 17.5h.01M12 6.5h4M12 17.5h4" />
        </svg>
      );
    case 'CEO':
      return (
        <svg {...base} className={className}>
          <rect x="6" y="4" width="12" height="16" rx="4" />
          <path d="M9 10h6M9 14h6M12 20v2" />
        </svg>
      );
    case 'CTO':
      return (
        <svg {...base} className={className}>
          <rect x="5" y="4" width="14" height="12" rx="2" />
          <path d="M8 9h8M8 12h5M8 16v4M12 16v4M16 16v4" />
        </svg>
      );
    case 'POSTE':
      return (
        <svg {...base} className={className}>
          <path d="M12 3v18M6 7h12M8 21h8" />
        </svg>
      );
    case 'CAMARA':
      return (
        <svg {...base} className={className}>
          <rect x="4" y="5" width="16" height="14" rx="2" />
          <path d="M4 12h16M12 5v14" />
        </svg>
      );
    case 'CLIENTE':
      return (
        <svg {...base} className={className}>
          <path d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" />
          <path d="M9.5 21v-6h5v6" />
        </svg>
      );
  }
}

export function IconCable({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="5" cy="18" r="2.2" />
      <circle cx="19" cy="6" r="2.2" />
      <path d="M7 16.5C10.5 13.5 9.5 9 13 7.5c1.5-.6 2.8-.8 4-1.2" />
    </svg>
  );
}

export function IconEditCable({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="5" cy="18" r="2" />
      <circle cx="12" cy="11" r="2.3" />
      <circle cx="19" cy="6" r="2" />
      <path d="M6.5 16.5l4-4M13.8 9.6l3.5-2.5" />
    </svg>
  );
}

export function IconFlashlight({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M13 2L4 14h6l-1 8 9-12h-6z" />
    </svg>
  );
}

export function IconCoverage({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="8.5" strokeDasharray="3 2.5" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 12l5.5-5.5" />
    </svg>
  );
}

export function IconBudget({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M4.5 16.5a8.5 8.5 0 1 1 15 0" />
      <path d="M12 14l4-4.5" />
      <circle cx="12" cy="14" r="1.5" />
      <path d="M7 18h10" />
    </svg>
  );
}

export function IconPolesToggle({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M10 4v16M5 8h10M7 20h6" />
      <circle cx="18" cy="16" r="3" />
      <circle cx="18" cy="16" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconImport({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M12 15V4M8 8l4-4 4 4" />
      <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
    </svg>
  );
}

export function IconExport({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M12 4v11M8 11l4 4 4-4" />
      <path d="M4 16v2.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V16" />
    </svg>
  );
}

export function IconChevronDown({ className }: IconProps) {
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export function IconHelp({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.2a2.6 2.6 0 0 1 5 .8c0 1.6-2.5 2-2.5 3.5" />
      <circle cx="12" cy="17" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconClose({ className }: IconProps) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M18 6L6 18M6 6l12 12" />
    </svg>
  );
}

export function IconCollapse({ className }: IconProps) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M6 15l6-6 6 6" />
    </svg>
  );
}

export function IconExpand({ className }: IconProps) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export function IconFocus({ className }: IconProps) {
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
    </svg>
  );
}

export function IconRefresh({ className }: IconProps) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

export function IconUnifilar({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="2.5" y="9" width="4.5" height="6" rx="1" />
      <rect x="10" y="4" width="4" height="5" rx="1" />
      <rect x="10" y="15" width="4" height="5" rx="1" />
      <rect x="17.5" y="3" width="4" height="4" rx="1" />
      <rect x="17.5" y="10" width="4" height="4" rx="1" />
      <rect x="17.5" y="17" width="4" height="4" rx="1" />
      <path d="M7 12h1.5v-5.5H10M8.5 12v5.5H10M14 6.5h2v-1.5h1.5M16 6.5v5.5h1.5M14 17.5h2v1.5h1.5" />
    </svg>
  );
}

export function IconMaximize({ className }: IconProps) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
    </svg>
  );
}

export function IconRestore({ className }: IconProps) {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" />
    </svg>
  );
}

export function IconNapArea({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <polygon points="4,9 12,3 20,8 18,19 7,20" fill="currentColor" fillOpacity="0.16" />
      <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconInventory({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4V2.8a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V4" />
      <path d="M9 10h6M9 14h6M9 18h4" />
    </svg>
  );
}

export function IconSidebar({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9.5 4v16" />
      <path d="M13 9h5M13 13h5M13 17h3" />
    </svg>
  );
}

export function IconFolder({ className }: IconProps) {
  return (
    <svg {...base} className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

