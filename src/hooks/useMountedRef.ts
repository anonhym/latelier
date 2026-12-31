import React from 'react';

/** Whether the component is still on screen, for a request that can settle after it has gone. */
export function useMountedRef(): React.RefObject<boolean> {
  const ref = React.useRef(false);
  React.useEffect(() => {
    ref.current = true;
    return () => {
      ref.current = false;
    };
  }, []);
  return ref;
}
