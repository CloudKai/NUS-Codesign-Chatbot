/** Authored 1.6px stroke icons shared by the staff dashboard. */
import type { ReactNode } from 'react';

interface IconProps {
  children: ReactNode;
  size?: number;
}

function Icon({ children, size = 16 }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      {children}
    </svg>
  );
}

export function ProgressIcon() {
  return (
    <Icon>
      <path d="M2.5 12.5V9.5M6.2 12.5V6.5M9.9 12.5V8M13.6 12.5V3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </Icon>
  );
}

export function StudentsIcon() {
  return (
    <Icon>
      <circle cx="6.2" cy="5.8" r="2.3" stroke="currentColor" strokeWidth="1.5" />
      <path d="M2.2 13c.4-2.2 2-3.4 4-3.4s3.6 1.2 4 3.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M10.6 3.8a2.1 2.1 0 0 1 0 4M11.8 9.9c1.3.4 2 1.5 2.2 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </Icon>
  );
}

export function ProjectsIcon() {
  return (
    <Icon>
      <rect x="2.2" y="2.2" width="7.4" height="7.4" rx="1.4" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6.4 13.8h5.6a1.4 1.4 0 0 0 1.4-1.4V6.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </Icon>
  );
}

export function ThinkingIcon() {
  return (
    <Icon>
      <path d="M8 2.2 13.8 8 8 13.8 2.2 8 8 2.2Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="1.5" fill="currentColor" />
    </Icon>
  );
}

export function ParticipationIcon() {
  return (
    <Icon>
      <path d="M3.4 13V9.4M8 13V6.6M12.6 13V4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M2.2 13h11.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity=".45" />
    </Icon>
  );
}

export function ResearchIcon() {
  return (
    <Icon>
      <circle cx="7.2" cy="7.2" r="4.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.4 10.4 13.6 13.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </Icon>
  );
}

export function PanelIcon() {
  return (
    <Icon size={17}>
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6 2.8v10.4" stroke="currentColor" strokeWidth="1.5" />
    </Icon>
  );
}

export function SearchIcon() {
  return (
    <Icon>
      <circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.2 10.2 13.6 13.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </Icon>
  );
}

export function MoonIcon() {
  return (
    <Icon size={17}>
      <path d="M10.4 2.4a5.4 5.4 0 1 0 3.2 9.5 6.4 6.4 0 0 1-3.2-9.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </Icon>
  );
}

export function SunIcon() {
  return (
    <Icon size={17}>
      <circle cx="8" cy="8" r="2.8" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </Icon>
  );
}
