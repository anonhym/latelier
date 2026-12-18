import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../api/atelier';
import { useLatest } from '../../commands/useLatest';
import { HOME_PAGE } from './agentsPage';
import { requestAgentsPage } from './agentsNav';

/**
 * Renders nothing: when the user clicks an OS notification main focuses the
 * window and pushes this, and Agents Home, where Needs you is listed, comes
 * forward. From any screen: the request waits for the Workspace if it is not
 * the screen showing.
 */
export function FocusNeedsYou() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const pathRef = useLatest(pathname);
  React.useEffect(
    () =>
      api.agentAccess.onFocusNeedsYou(() => {
        requestAgentsPage(HOME_PAGE);
        if (pathRef.current !== '/workspace') void navigate('/workspace');
      }),
    [navigate, pathRef],
  );
  return null;
}
