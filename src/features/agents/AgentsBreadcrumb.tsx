import React from 'react';
import { themeVars } from '../../theme/themeVars';
import type { AgentsCrumb, AgentsPage } from './agentsPage';

/**
 * The title bar's breadcrumb while the Agents tab is in front (X30 §4, §19.8):
 * `Agents › {page}` or `Agents › {Agent} › {session}`. Every crumb but the
 * last is a link to its page, reachable by keyboard; the last is the page in
 * front. Plain text: Agent names and folders came from the Agent's side.
 */
export function AgentsBreadcrumb({ crumbs, onNavigate }: { crumbs: readonly AgentsCrumb[]; onNavigate: (page: AgentsPage) => void }) {
  const T = themeVars;
  return (
    <nav
      aria-label="Location"
      data-testid="agents-breadcrumb"
      style={{ display: 'flex', alignItems: 'center', gap: T.gapXs, minWidth: 0, overflow: 'hidden', fontSize: T.fsSm }}
    >
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        const style: React.CSSProperties = {
          color: T.text,
          fontWeight: last ? 600 : 400,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          minWidth: 0,
        };
        const target = c.page;
        return (
          <React.Fragment key={i}>
            {i > 0 && (
              <span aria-hidden style={{ color: T.textGhost, flexShrink: 0 }}>
                ›
              </span>
            )}
            {!last && target ? (
              <button
                type="button"
                title={c.label}
                data-testid="agents-crumb-link"
                onClick={() => onNavigate(target)}
                style={{ ...style, background: 'none', border: 'none', padding: 0, font: 'inherit', cursor: 'pointer', color: T.textMuted, textDecoration: 'underline', textUnderlineOffset: 2 }}
              >
                {c.label}
              </button>
            ) : (
              <span title={c.label} aria-current={last ? 'page' : undefined} style={style}>
                {c.label}
              </span>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
}
