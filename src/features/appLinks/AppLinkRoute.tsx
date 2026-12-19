import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../api/atelier';
import { useLatest } from '../../commands/useLatest';

/**
 * Renders nothing: a `latelier://` link that arrives while another screen
 * shows brings the Workspace forward, which takes the link when it mounts
 * (X32 §6). On the Workspace itself the Workspace's own listener takes it.
 */
export function AppLinkRoute() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const pathRef = useLatest(pathname);
  React.useEffect(
    () =>
      api.app.onOpenLink(() => {
        if (pathRef.current !== '/workspace') void navigate('/workspace');
      }),
    [navigate, pathRef],
  );
  return null;
}
