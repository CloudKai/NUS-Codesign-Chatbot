/**
 * Top bar mirroring the student app header: wordmark pill, role label, then
 * icon controls. It carries the one honest data-source disclosure, so the
 * navigation does not repeat it.
 */
import { PanelIcon, MoonIcon, SunIcon } from './Icons';
import type { SessionAccount } from '../api/session';

interface TopBarProps {
  navOpen: boolean;
  onToggleNav: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  source?: 'synthetic' | 'live';
  account?: SessionAccount | null;
}

export function TopBar({ navOpen, onToggleNav, theme, onToggleTheme, source = 'synthetic', account = null }: TopBarProps) {
  const dark = theme === 'dark';
  const live = source === 'live';
  const roleLabel = account?.role === 'admin' ? 'Admin' : 'Lecturer';
  return (
    <header className="app-header">
      <button
        id="navToggle"
        type="button"
        className="icon-btn"
        aria-expanded={navOpen}
        aria-controls={navOpen ? 'staffnav' : undefined}
        aria-label={navOpen ? 'Hide navigation' : 'Show navigation'}
        title={navOpen ? 'Hide navigation' : 'Show navigation'}
        onClick={onToggleNav}
      >
        <PanelIcon />
      </button>
      <div className="brand">
        <span className="wordmark">CDE2300</span>
        <span className="reader-label">{live ? roleLabel : 'Lecturer'}</span>
      </div>
      <div className="header-actions">
        {live ? (
          <a className="hint" href="/api/v1/auth/logout">
            Sign out
          </a>
        ) : (
          <span className="badge" title="Synthetic fixture data. No live cohort data.">
            <span className="max-[640px]:hidden">Synthetic data</span>
            <span className="hidden max-[640px]:inline">Synthetic</span>
          </span>
        )}
        <button
          id="themeToggle"
          type="button"
          className="icon-btn"
          aria-pressed={dark}
          aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
          title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={onToggleTheme}
        >
          {dark ? <SunIcon /> : <MoonIcon />}
        </button>
      </div>
    </header>
  );
}
