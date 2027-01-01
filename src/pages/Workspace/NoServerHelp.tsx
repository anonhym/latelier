import React from 'react';
import { Button, UnstyledButton } from '@mantine/core';
import { I } from '../../icons';
import { themeVars } from '../../theme/themeVars';
import { copyToClipboard } from '../../utils/clipboard';
import { openLink } from '../../features/updates/updateActions';

/** Published on the loopback address only: without it Docker opens the port to the whole network. */
const DOCKER_COMMAND = 'docker run -d -p 127.0.0.1:27017:27017 mongo:8';
const LOCAL_URI = 'mongodb://localhost:27017';
const ATLAS_URL = 'https://www.mongodb.com/cloud/atlas/register';
const MONO = 'var(--atelier-font-mono, "JetBrains Mono", monospace)';

/**
 * The welcome canvas's way in for someone with no server (C03 §13.5). It only
 * explains: the app starts nothing and looks for nothing.
 */
export function NoServerHelp({ onFillUri, disabled }: { onFillUri: (uri: string) => void; disabled: boolean }) {
  const T = themeVars;
  const [open, setOpen] = React.useState(false);
  const panelId = React.useId();
  const heading = { fontSize: T.fsMd, fontWeight: 600, color: T.text };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: T.gapSm, fontSize: T.fsSm }}>
      <UnstyledButton
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((o) => !o)}
        style={{
          display: 'flex',
          alignItems: 'center',
          alignSelf: 'flex-start',
          gap: T.gapXs,
          fontSize: T.fsSm,
          color: T.accentInk,
        }}
      >
        No MongoDB yet?
        <span aria-hidden style={{ display: 'inline-flex' }}>{open ? I.chevD : I.chevR}</span>
      </UnstyledButton>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="No MongoDB yet?"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: T.gapLg,
            padding: 16,
            color: T.textMuted,
            background: T.surface,
            border: `1px solid ${T.border}`,
            borderRadius: T.r,
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: T.gapSm }}>
            <div style={heading}>Run one on this computer</div>
            <div>With Docker installed, paste this in a terminal.</div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: T.gapSm,
                padding: '4px 4px 4px 12px',
                background: T.bg,
                borderRadius: T.rs,
              }}
            >
              <code style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontFamily: MONO, color: T.text }}>
                {DOCKER_COMMAND}
              </code>
              <Button
                variant="default"
                size="xs"
                leftSection={I.copy}
                aria-label="Copy the Docker command"
                onClick={() => void copyToClipboard(DOCKER_COMMAND, 'Command copied')}
              >
                Copy
              </Button>
            </div>
            <UnstyledButton
              disabled={disabled}
              onClick={() => onFillUri(LOCAL_URI)}
              style={{ alignSelf: 'flex-start', fontSize: T.fsSm, color: T.accentInk }}
            >
              Fill in {LOCAL_URI}
            </UnstyledButton>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: T.gapLg,
              paddingTop: 16,
              borderTop: `1px solid ${T.border}`,
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={heading}>Use a free cloud cluster</div>
              <div style={{ marginTop: 4 }}>Create one on MongoDB Atlas, then paste its URI above.</div>
            </div>
            <Button
              variant="default"
              size="xs"
              leftSection={I.open}
              onClick={() => openLink(ATLAS_URL, 'Could not open MongoDB Atlas')}
            >
              Open Atlas
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
