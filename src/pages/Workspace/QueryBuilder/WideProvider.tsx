import React from 'react';
import { WideContext } from './contexts';

const WIDE_PANEL_PX = 560;

export function WideProvider({ children }: { children: React.ReactNode }) {
  const sentinel = React.useRef<HTMLSpanElement>(null);
  const [wide, setWide] = React.useState(false);
  React.useLayoutEffect(() => {
    const el = sentinel.current;
    const panel = el?.closest('[data-testid="inspector"]') ?? el?.nextElementSibling ?? null;
    if (!panel || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => setWide(panel.getBoundingClientRect().width >= WIDE_PANEL_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      <span ref={sentinel} hidden />
      <WideContext.Provider value={wide}>{children}</WideContext.Provider>
    </>
  );
}
