/**
 * Staff navigation: one tab per distinct staff job, in the student sidebar's
 * visual language (236px pale rail, 14px rows, cobalt selection).
 */
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { useMediaQuery } from '../lib/useMediaQuery';
import type { ViewId } from '../lib/views';

export interface NavItem {
  id: ViewId;
  label: string;
  icon: ReactNode;
  count?: string;
}

interface SideNavProps {
  items: NavItem[];
  activeId: ViewId;
  onSelect: (id: ViewId) => void;
  tabRefs: RefObject<Array<HTMLButtonElement | null>>;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  cohortSize: number | null;
  cohortRange: string;
}

export function SideNav({
  items,
  activeId,
  onSelect,
  tabRefs,
  onKeyDown,
  cohortSize,
  cohortRange,
}: SideNavProps) {
  const narrow = useMediaQuery('(max-width: 900px)');

  return (
    <nav id="staffnav" aria-label="Staff views" className="staff-nav">
      <div className="staff-cohort">
        <strong>{cohortSize === null ? 'Cohort' : `${cohortSize} students`}</strong>
        <span>{cohortRange}</span>
      </div>

      <div
        role="tablist"
        aria-orientation={narrow ? 'horizontal' : 'vertical'}
        aria-label="Staff views"
        className="staff-tabs"
        onKeyDown={onKeyDown}
      >
        {items.map((item, index) => {
          const selected = item.id === activeId;
          return (
            <button
              key={item.id}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`tab-${item.id}`}
              aria-controls={`panel-${item.id}`}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(item.id)}
              className="staff-tab"
            >
              {item.icon}
              <span>{item.label}</span>
              {item.count ? <span className="tab-count">{item.count}</span> : null}
            </button>
          );
        })}
      </div>

      <p className="staff-nav-foot">Read-only staff view.</p>
    </nav>
  );
}
