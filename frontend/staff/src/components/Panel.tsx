/**
 * Panel chrome: one section per navigable staff view, in the student surface
 * language — white card, hairline border, 12px corners, compact header.
 */
import type { ReactNode } from 'react';

interface PanelProps {
  id: string;
  title: string;
  subtitle?: string;
  meta?: ReactNode;
  hidden: boolean;
  children: ReactNode;
  bodyClassName?: string;
}

export function Panel({ id, title, subtitle, meta, hidden, children, bodyClassName = '' }: PanelProps) {
  return (
    <section
      id={`panel-${id}`}
      role="tabpanel"
      aria-labelledby={`tab-${id}`}
      tabIndex={0}
      hidden={hidden}
      className="min-w-0 overflow-hidden rounded-xl border border-line bg-surface focus:outline-none"
    >
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-[5px] border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
          {subtitle ? <p className="mt-[2px] text-[12.5px] leading-[1.45] text-ink-3">{subtitle}</p> : null}
        </div>
        {meta ? <p className="text-[12px] text-ink-3">{meta}</p> : null}
      </header>
      <div className={`p-4 ${bodyClassName}`}>{children}</div>
    </section>
  );
}
