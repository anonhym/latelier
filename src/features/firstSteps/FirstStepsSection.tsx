import React from 'react';
import { ActionIcon, UnstyledButton, VisuallyHidden } from '@mantine/core';
import type { FirstStepId } from '@shared/types';
import { I } from '../../icons';
import { themeVars as T } from '../../theme/themeVars';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { focusNavigator } from '../../pages/Workspace/focusNavigator';
import { useFirstSteps } from './FirstStepsContext';
import { FIRST_STEPS } from './steps';

interface FirstStepsSectionProps {
  /** Shows how to do a step. Returns what a screen reader should hear, or null when the screen says it already. */
  onStep: (id: FirstStepId) => string | null;
}

/** The First steps list at the foot of the navigator (X06 §9). Draws nothing when there is no list. */
export function FirstStepsSection({ onStep }: FirstStepsSectionProps) {
  const { list, finished, toggleCollapsed, hide } = useFirstSteps();
  const [spoken, setSpoken] = React.useState('');
  const bodyId = React.useId();
  if (!list) return null;

  const done = list.done.length;
  const mac = isMacRenderer();
  return (
    <section
      aria-label="First steps"
      style={{ borderTop: `1px solid ${T.border}`, flexShrink: 0, fontSize: T.fsSm, color: T.text }}
    >
      <VisuallyHidden aria-live="polite">{finished ? 'First steps: all done.' : spoken}</VisuallyHidden>
      <div style={{ display: 'flex', alignItems: 'center', gap: T.gapSm, padding: '10px 8px 8px 12px' }}>
        <UnstyledButton
          aria-expanded={!list.collapsed}
          aria-controls={bodyId}
          onClick={toggleCollapsed}
          style={{ flex: 1, display: 'flex', alignItems: 'center', gap: T.gapXs, fontSize: T.fsSm, fontWeight: 600 }}
        >
          <span aria-hidden style={{ display: 'flex', color: T.textMuted }}>
            {list.collapsed ? I.chevR : I.chevD}
          </span>
          First steps{' '}
          <span style={{ fontWeight: 400, color: T.textMuted }}>
            {done} of {FIRST_STEPS.length}
          </span>
        </UnstyledButton>
        <ActionIcon
          variant="subtle"
          color="gray"
          size={24}
          aria-label="Hide first steps"
          onClick={() => {
            hide();
            // The button goes with the list; the keyboard stays in the sidebar.
            focusNavigator();
          }}
        >
          {I.close}
        </ActionIcon>
      </div>
      <div aria-hidden style={{ height: 3, margin: '0 12px', borderRadius: 2, background: T.border }}>
        <div
          style={{ height: 3, borderRadius: 2, width: `${(done / FIRST_STEPS.length) * 100}%`, background: T.accent }}
        />
      </div>
      <div id={bodyId} style={{ paddingBottom: 8 }}>
        {!list.collapsed && finished && (
          <div style={{ padding: '10px 12px 6px', color: T.textMuted }}>
            You have tried them all. Settings has <strong style={{ color: T.text, fontWeight: 500 }}>Show first steps</strong>{' '}
            if you want it back.
          </div>
        )}
        {!list.collapsed && !finished && (
          <ul style={{ listStyle: 'none', margin: '6px 4px 0', padding: 0 }}>
            {FIRST_STEPS.map((step) => {
              const ticked = list.done.includes(step.id);
              return (
                <li key={step.id}>
                  <UnstyledButton
                    className="atelier-first-step"
                    // Cleared first: a live region repeats nothing when its text does not change.
                    onClick={() => {
                      setSpoken('');
                      const say = onStep(step.id);
                      if (say) requestAnimationFrame(() => setSpoken(say));
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: T.gapSm,
                      width: '100%',
                      height: 30,
                      padding: '0 8px',
                      borderRadius: 6,
                      fontSize: T.fsSm,
                      color: ticked ? T.textMuted : T.text,
                    }}
                  >
                    <span
                      aria-hidden
                      style={{
                        width: 16,
                        height: 16,
                        flexShrink: 0,
                        boxSizing: 'border-box',
                        borderRadius: '50%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        ...(ticked
                          ? { background: 'var(--mantine-primary-color-filled)', color: '#fff' }
                          : { border: `1.5px solid ${T.textMuted}` }),
                      }}
                    >
                      {ticked && I.check}
                    </span>
                    <span style={{ flex: 1, whiteSpace: 'nowrap' }}>{step.label}</span>
                    {ticked && <VisuallyHidden>, done</VisuallyHidden>}
                    {!ticked && step.shortcut && (
                      <span style={{ fontSize: T.fsXs, color: T.textMuted }}>{formatShortcut(step.shortcut, mac)}</span>
                    )}
                  </UnstyledButton>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
