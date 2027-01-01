import React from 'react';
import { Button, Group, Modal, SegmentedControl, Select, Stack, Switch, Tabs, Text, VisuallyHidden } from '@mantine/core';
import { fixedModalStyles } from '../components/fixedModal';
import { useHints } from '../hints/HintsContext';
import { useFirstSteps } from '../features/firstSteps/FirstStepsContext';
import { FIRST_STEPS_BACK } from '../features/firstSteps/steps';
import { api, getErrorMessage } from '../api/atelier';
import { invalidateRecentValuesCache } from '../features/fieldSuggestions/sources';
import { notify } from '../theme/notifications';
import { useDialogFocusReturn } from '../hooks/useDialogFocusReturn';
import { CONFIRM_DESTRUCTIVE_PREF_KEY } from './Workspace/scriptDestructiveScan';
import {
  applyEditorFontSize,
  EDITOR_FONT_SIZE_MAX,
  EDITOR_FONT_SIZE_MIN,
  EDITOR_FONT_SIZE_PREF_KEY,
  isEditorFontSize,
  useThemeMode,
  type ThemeMode,
} from '../ThemeContext';
import {
  DEFAULT_PAGE_SIZE_PREF_KEY,
  DEFAULT_VIEW_PREF_KEY,
  PAGE_SIZE_OPTIONS,
  RESULT_VIEW_OPTIONS,
} from '../state/workspaceTabs';
import { AgentAccessSection } from '../features/agentAccess/AgentAccessSection';
import { AboutUpdatesSection } from '../features/updates/AboutUpdatesSection';
import { useUpdateState } from '../features/updates/updateStateContext';
import type { ResultViewMode } from '@shared/types';
import { CROSS_PASTE_PREF_KEY } from '../state/pasteWarning';
import { applyFormatOnRun, FORMAT_ON_RUN_PREF_KEY } from '../state/formatOnRun';
import { LOCAL_TIME_ZONE, setTimeZone, useTimeZone } from '../state/timeZone';
import { timeZoneNames } from '../utils/dateTime';
import {
  applyQueryTimeLimit,
  loadQueryTimeLimit,
  QUERY_TIME_LIMIT_PREF_KEY,
  useQueryTimeLimit,
} from '../state/queryTimeLimit';
import { loadVerboseLogging, setVerboseLogging, useVerboseLogging } from '../state/verboseLogging';
import { QUERY_TIME_LIMIT_OPTIONS } from './Workspace/queryCaps';
import { LIVE_CAP_OPTIONS } from './Workspace/Live/liveFeed';
import { applyLiveCap, LIVE_CAP_PREF_KEY, useLiveCap } from './Workspace/Live/liveFeedStore';
import { loadBuilderPrefs, setBuilderPref, useBuilderPrefs, type BuilderPrefs } from '../state/builderPrefs';

const RESTORE_TABS_KEY = 'ui.workspace.restoreTabs';
const CONNECT_ON_LAUNCH_KEY = 'ui.workspace.connectOnLaunch';
const CONFIRM_DESTRUCTIVE_KEY = CONFIRM_DESTRUCTIVE_PREF_KEY;

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

const TIME_ZONE_OPTIONS = [
  { value: LOCAL_TIME_ZONE, label: 'Local (current)' },
  ...timeZoneNames().map((name) => ({ value: name, label: name })),
];

const TIME_LIMIT_SELECT_DATA = QUERY_TIME_LIMIT_OPTIONS.map((s) => ({ value: String(s), label: `${s} s` }));
const LIVE_CAP_SELECT_DATA = LIVE_CAP_OPTIONS.map((n) => ({ value: String(n), label: n.toLocaleString('en-US') }));
const PAGE_SIZE_SELECT_DATA = PAGE_SIZE_OPTIONS.map(String);
const FONT_SIZE_SELECT_DATA = Array.from(
  { length: EDITOR_FONT_SIZE_MAX - EDITOR_FONT_SIZE_MIN + 1 },
  (_, i) => String(EDITOR_FONT_SIZE_MIN + i),
);

// Preferences are things the user chooses; maintenance is things the user does.
const SECTION_GROUPS = [
  {
    label: 'Preferences',
    sections: [
      { value: 'appearance', label: 'Appearance' },
      { value: 'results', label: 'Results' },
      { value: 'builder', label: 'Query Builder' },
      { value: 'editor', label: 'Editor and startup' },
      { value: 'agents', label: 'Agent Access' },
    ],
  },
  {
    label: 'Maintenance',
    sections: [
      { value: 'maintenance', label: 'Data and support' },
      { value: 'about', label: 'About and updates' },
    ],
  },
];

function Section({ value, children }: { value: string; children: React.ReactNode }) {
  return (
    <Tabs.Panel value={value}>
      <Stack gap="lg">{children}</Stack>
    </Tabs.Panel>
  );
}

const BUILDER_SWITCHES: Array<{ name: keyof BuilderPrefs; label: string; description: string }> = [
  {
    name: 'autoConvert',
    label: 'Convert values when a field changes',
    description:
      "When a condition's new field is sampled as another type and the typed value reads as it, switch the type at once, with an Undo. Off, the switch is only offered.",
  },
  {
    name: 'matchEither',
    label: 'Offer Match either on mixed fields',
    description:
      'When a field holds two types, offer to turn an equality into a list that matches the value as each. Off, only the hint shows.',
  },
  {
    name: 'rankOperators',
    label: 'Rank operators by use',
    description:
      'The operator list puts the ones you pick most first in each group. Off, the order is fixed and picks are not counted.',
  },
];

function BuilderSection() {
  const prefs = useBuilderPrefs();
  React.useEffect(() => {
    loadBuilderPrefs().catch((err: unknown) =>
      notify.error(getErrorMessage(err, 'Failed to read the Query Builder settings.')),
    );
  }, []);
  return BUILDER_SWITCHES.map(({ name, label, description }) => (
    <Group key={name} justify="space-between" align="flex-start" wrap="nowrap">
      <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
        <Text size="sm" fw={600}>
          {label}
        </Text>
        <Text id={`builder-${name}-description`} size="xs" c="dimmed">
          {description}
        </Text>
      </Stack>
      <Switch
        aria-label={label}
        aria-describedby={`builder-${name}-description`}
        checked={prefs[name]}
        onChange={(e) =>
          void setBuilderPref(name, e.currentTarget.checked).catch((err: unknown) =>
            notify.error(getErrorMessage(err, 'Failed to save the Query Builder setting.')),
          )
        }
      />
    </Group>
  ));
}

/** The rail's sign that an update is waiting: a small accent dot, spoken as text. */
function UpdateDot() {
  return (
    <>
      <span
        aria-hidden="true"
        data-testid="about-update-dot"
        style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--atelier-accent)' }}
      />
      <VisuallyHidden>, update ready</VisuallyHidden>
    </>
  );
}

export type SettingsSection = 'appearance' | 'results' | 'builder' | 'editor' | 'agents' | 'maintenance' | 'about';

interface SettingsModalProps {
  /** A link about one setting opens on the section that holds it. */
  initialSection?: SettingsSection;
  onClose: () => void;
}

export function SettingsModal({ initialSection = 'appearance', onClose }: SettingsModalProps) {
  const { reset } = useHints();
  const { restart: showFirstSteps } = useFirstSteps();
  const close = useDialogFocusReturn(onClose);
  const updateReady = useUpdateState().status === 'ready';
  const [section, setSection] = React.useState<string>(initialSection);
  const [resetting, setResetting] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [clearingValues, setClearingValues] = React.useState(false);

  // Unset means restore, so the switch starts on.
  const [restoreTabs, setRestoreTabs] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    api.prefs
      .get<boolean>(RESTORE_TABS_KEY)
      .then((v) => {
        if (!cancelled) setRestoreTabs(v !== false);
      })
      .catch((err) => notify.error(getErrorMessage(err, 'Failed to read the tab restore setting.')));
    return () => {
      cancelled = true;
    };
  }, []);

  // Unset means connect, so the switch starts on (X16 §4.7).
  const [connectOnLaunch, setConnectOnLaunch] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    api.prefs
      .get<boolean>(CONNECT_ON_LAUNCH_KEY)
      .then((v) => {
        if (!cancelled) setConnectOnLaunch(v !== false);
      })
      .catch((err) => notify.error(getErrorMessage(err, 'Failed to read the connect on launch setting.')));
    return () => {
      cancelled = true;
    };
  }, []);

  // Unset means confirm, so the switch starts on (W12 §8.4).
  const [confirmDestructive, setConfirmDestructive] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    api.prefs
      .get<boolean>(CONFIRM_DESTRUCTIVE_KEY)
      .then((v) => {
        if (!cancelled) setConfirmDestructive(v !== false);
      })
      .catch((err) => notify.error(getErrorMessage(err, 'Failed to read the destructive script setting.')));
    return () => {
      cancelled = true;
    };
  }, []);

  const handleConfirmDestructive = async (next: boolean) => {
    setConfirmDestructive(next);
    try {
      await api.prefs.set(CONFIRM_DESTRUCTIVE_KEY, next);
    } catch (err) {
      setConfirmDestructive(!next);
      notify.error(getErrorMessage(err, 'Failed to save the destructive script setting.'));
    }
  };

  // Unset means warn, so the switch starts on (X25 §5).
  const [crossPasteWarning, setCrossPasteWarning] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    api.prefs
      .get<boolean>(CROSS_PASTE_PREF_KEY)
      .then((v) => {
        if (!cancelled) setCrossPasteWarning(v !== false);
      })
      .catch((err) => notify.error(getErrorMessage(err, 'Failed to read the paste warning setting.')));
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCrossPasteWarning = async (next: boolean) => {
    setCrossPasteWarning(next);
    try {
      await api.prefs.set(CROSS_PASTE_PREF_KEY, next);
    } catch (err) {
      setCrossPasteWarning(!next);
      notify.error(getErrorMessage(err, 'Failed to save the paste warning setting.'));
    }
  };

  // Unset means off (A03 §3.1).
  const [formatStages, setFormatStages] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    api.prefs
      .get<boolean>(FORMAT_ON_RUN_PREF_KEY)
      .then((v) => {
        if (!cancelled) setFormatStages(v === true);
      })
      .catch((err) => notify.error(getErrorMessage(err, 'Failed to read the format on run setting.')));
    return () => {
      cancelled = true;
    };
  }, []);

  const handleFormatStages = async (next: boolean) => {
    setFormatStages(next);
    applyFormatOnRun(next);
    try {
      await api.prefs.set(FORMAT_ON_RUN_PREF_KEY, next);
    } catch (err) {
      setFormatStages(!next);
      applyFormatOnRun(!next);
      notify.error(getErrorMessage(err, 'Failed to save the format on run setting.'));
    }
  };

  // Null until main answers; the row stays hidden rather than guess.
  const [columnKeyProtected, setColumnKeyProtected] = React.useState<boolean | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    api.secrets
      .status()
      .then(({ columnKeyProtected: isProtected }) => {
        if (!cancelled) setColumnKeyProtected(isProtected);
      })
      .catch((err) => notify.error(getErrorMessage(err, 'Failed to read the local data protection status.')));
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRestoreTabs = async (next: boolean) => {
    setRestoreTabs(next);
    try {
      await api.prefs.set(RESTORE_TABS_KEY, next);
    } catch (err) {
      setRestoreTabs(!next);
      notify.error(getErrorMessage(err, 'Failed to save the tab restore setting.'));
    }
  };

  const handleConnectOnLaunch = async (next: boolean) => {
    setConnectOnLaunch(next);
    try {
      await api.prefs.set(CONNECT_ON_LAUNCH_KEY, next);
    } catch (err) {
      setConnectOnLaunch(!next);
      notify.error(getErrorMessage(err, 'Failed to save the connect on launch setting.'));
    }
  };

  const [themeMode, setThemeMode] = useThemeMode();
  const timeZone = useTimeZone();
  const handleTimeZone = (value: string | null) => {
    if (value === null) return;
    setTimeZone(value === LOCAL_TIME_ZONE ? undefined : value).catch((err: unknown) =>
      notify.error(getErrorMessage(err, 'Failed to save the time zone setting.')),
    );
  };

  // Unset values show the defaults the app applies: 50 rows, Tree, 13px.
  const [pageSize, setPageSize] = React.useState<number>(50);
  const [view, setView] = React.useState<ResultViewMode>('Tree');
  const [fontSize, setFontSize] = React.useState<number>(13);

  React.useEffect(() => {
    let cancelled = false;
    const fail = (err: unknown, what: string) =>
      notify.error(getErrorMessage(err, `Failed to read the ${what} setting.`));
    api.prefs
      .get<number>(DEFAULT_PAGE_SIZE_PREF_KEY)
      .then((v) => {
        if (!cancelled && typeof v === 'number' && (PAGE_SIZE_OPTIONS as readonly number[]).includes(v)) {
          setPageSize(v);
        }
      })
      .catch((err) => fail(err, 'default page size'));
    api.prefs
      .get<string>(DEFAULT_VIEW_PREF_KEY)
      .then((v) => {
        if (!cancelled && (RESULT_VIEW_OPTIONS as readonly unknown[]).includes(v)) {
          setView(v as ResultViewMode);
        }
      })
      .catch((err) => fail(err, 'default result view'));
    api.prefs
      .get<number>(EDITOR_FONT_SIZE_PREF_KEY)
      .then((v) => {
        if (!cancelled && isEditorFontSize(v)) setFontSize(v);
      })
      .catch((err) => fail(err, 'editor font size'));
    return () => {
      cancelled = true;
    };
  }, []);

  const savePref = async <T,>(key: string, next: T, prev: T, revert: (v: T) => void, what: string) => {
    try {
      await api.prefs.set(key, next);
    } catch (err) {
      revert(prev);
      notify.error(getErrorMessage(err, `Failed to save the ${what} setting.`));
    }
  };

  const handlePageSize = (value: string | null) => {
    const next = Number.parseInt(value ?? '', 10);
    if (!(PAGE_SIZE_OPTIONS as readonly number[]).includes(next)) return;
    const prev = pageSize;
    setPageSize(next);
    void savePref(DEFAULT_PAGE_SIZE_PREF_KEY, next, prev, setPageSize, 'default page size');
  };

  const timeLimit = useQueryTimeLimit();
  const liveCap = useLiveCap();

  React.useEffect(() => {
    loadQueryTimeLimit().catch((err) =>
      notify.error(getErrorMessage(err, 'Failed to read the query time limit setting.')),
    );
  }, []);

  const handleTimeLimit = (value: string | null) => {
    const next = Number.parseInt(value ?? '', 10);
    if (!QUERY_TIME_LIMIT_OPTIONS.includes(next)) return;
    const prev = timeLimit;
    applyQueryTimeLimit(next);
    void savePref(QUERY_TIME_LIMIT_PREF_KEY, next, prev, applyQueryTimeLimit, 'query time limit');
  };

  const handleLiveCap = (value: string | null) => {
    const next = Number.parseInt(value ?? '', 10);
    if (!LIVE_CAP_OPTIONS.includes(next)) return;
    const prev = liveCap;
    applyLiveCap(next);
    void savePref(LIVE_CAP_PREF_KEY, next, prev, applyLiveCap, 'number of live changes kept');
  };

  const handleView = (value: string) => {
    const next = value as ResultViewMode;
    const prev = view;
    setView(next);
    void savePref(DEFAULT_VIEW_PREF_KEY, next, prev, setView, 'default result view');
  };

  const handleFontSize = (value: string | null) => {
    const next = Number.parseInt(value ?? '', 10);
    if (!isEditorFontSize(next)) return;
    const prev = fontSize;
    setFontSize(next);
    applyEditorFontSize(next);
    void savePref(
      EDITOR_FONT_SIZE_PREF_KEY,
      next,
      prev,
      (v) => {
        setFontSize(v);
        applyEditorFontSize(v);
      },
      'editor font size',
    );
  };

  const verbose = useVerboseLogging();

  React.useEffect(() => {
    loadVerboseLogging().catch((err) =>
      notify.error(getErrorMessage(err, 'Failed to read the verbose logging setting.')),
    );
  }, []);

  const handleVerbose = (next: boolean) => {
    setVerboseLogging(next).catch((err: unknown) =>
      notify.error(getErrorMessage(err, 'Failed to save the verbose logging setting.')),
    );
  };

  const handleResetHints = () => {
    setResetting(true);
    reset();
    notify.success("Hints reset — you'll see them again as you use the app.");
    setResetting(false);
  };

  const handleClearValueHistory = async () => {
    setClearingValues(true);
    try {
      await api.recent.clearFieldValues();
      invalidateRecentValuesCache();
      notify.success('Value history cleared.');
    } catch (err) {
      notify.error(getErrorMessage(err, 'Failed to clear value history.'));
    } finally {
      setClearingValues(false);
    }
  };

  const handleExportDiagnostic = async () => {
    setExporting(true);
    try {
      const { path } = await api.app.diagnosticBundle();
      if (path) {
        notify.success(`Saved to ${path}`, { title: 'Diagnostic bundle exported' });
      }
    } catch (err) {
      notify.error(getErrorMessage(err, 'Failed to export bundle.'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal opened onClose={close} title="Settings" centered size={680} styles={fixedModalStyles(460)}>
      <Tabs
        value={section}
        onChange={(v) => v && setSection(v)}
        orientation="vertical"
        style={{ flex: 1, minHeight: 0 }}
        styles={{ tabLabel: { flex: 1, textAlign: 'left' } }}
      >
        <Tabs.List aria-label="Settings sections" style={{ width: 160, flexShrink: 0, marginRight: 16 }}>
          {SECTION_GROUPS.map((group) => (
            <React.Fragment key={group.label}>
              <Text role="presentation" size="xs" fw={600} tt="uppercase" mt={group.label === 'Preferences' ? 0 : 'md'} mb={4}>
                {group.label}
              </Text>
              {group.sections.map((s) => (
                // The open section's rail tab takes focus on open, not Close:
                // arrows then change section and Tab enters its controls.
                <Tabs.Tab
                  key={s.value}
                  value={s.value}
                  data-autofocus={s.value === section ? true : undefined}
                  rightSection={s.value === 'about' && updateReady ? <UpdateDot /> : undefined}
                >
                  {s.label}
                </Tabs.Tab>
              ))}
            </React.Fragment>
          ))}
        </Tabs.List>

        <div style={{ flex: 1, minWidth: 0, minHeight: 0, overflowY: 'auto' }}>
          <Section value="appearance">
            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Theme
                </Text>
                <Text size="xs" c="dimmed">
                  System follows the operating system's appearance.
                </Text>
              </Stack>
              <SegmentedControl
                size="xs"
                aria-label="Theme"
                data={THEME_OPTIONS}
                value={themeMode}
                onChange={(v) => setThemeMode(v as ThemeMode)}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Time zone
                </Text>
                <Text size="xs" c="dimmed">
                  How dates and times are shown. Stored values, queries, copies and exports stay in UTC.
                </Text>
              </Stack>
              <Select
                size="xs"
                w={210}
                aria-label="Time zone"
                searchable
                allowDeselect={false}
                nothingFoundMessage="No time zone matches"
                data={TIME_ZONE_OPTIONS}
                value={timeZone ?? LOCAL_TIME_ZONE}
                onChange={handleTimeZone}
              />
            </Group>
          </Section>

          <Section value="results">
            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Default page size
                </Text>
                <Text size="xs" c="dimmed">
                  Rows per page in a collection tab opened from now on.
                </Text>
              </Stack>
              <Select
                size="xs"
                w={90}
                aria-label="Default page size"
                allowDeselect={false}
                data={PAGE_SIZE_SELECT_DATA}
                value={String(pageSize)}
                onChange={handlePageSize}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Query time limit
                </Text>
                <Text size="xs" c="dimmed">
                  The server stops a find or an aggregation that runs longer, writes included. Counts,
                  previews, exports and scripts keep their own limits.
                </Text>
              </Stack>
              <Select
                size="xs"
                w={90}
                aria-label="Query time limit"
                allowDeselect={false}
                data={TIME_LIMIT_SELECT_DATA}
                value={String(timeLimit)}
                onChange={handleTimeLimit}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Default result view
                </Text>
                <Text size="xs" c="dimmed">
                  How a collection tab opened from now on shows its documents.
                </Text>
              </Stack>
              <SegmentedControl
                size="xs"
                aria-label="Default result view"
                data={[...RESULT_VIEW_OPTIONS]}
                value={view}
                onChange={handleView}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Live changes kept
                </Text>
                <Text size="xs" c="dimmed">
                  How many of the newest changes a collection&apos;s Live view keeps. Older ones fall off.
                </Text>
              </Stack>
              <Select
                size="xs"
                w={90}
                aria-label="Live changes kept"
                allowDeselect={false}
                data={LIVE_CAP_SELECT_DATA}
                value={String(liveCap)}
                onChange={handleLiveCap}
              />
            </Group>
          </Section>

          <Section value="builder">
            <BuilderSection />
          </Section>

          <Section value="editor">
            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Editor font size
                </Text>
                <Text size="xs" c="dimmed">
                  Script tab, aggregation stage bodies and the document editor, in pixels.
                </Text>
              </Stack>
              <Select
                size="xs"
                w={90}
                aria-label="Editor font size"
                allowDeselect={false}
                data={FONT_SIZE_SELECT_DATA}
                value={String(fontSize)}
                onChange={handleFontSize}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Format stages on run
                </Text>
                <Text id="format-on-run-description" size="xs" c="dimmed">
                  Running an aggregation pipeline re-indents its enabled stages. Only spacing and line
                  breaks change.
                </Text>
              </Stack>
              <Switch
                aria-label="Format stages on run"
                aria-describedby="format-on-run-description"
                checked={formatStages}
                onChange={(e) => void handleFormatStages(e.currentTarget.checked)}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Reopen tabs on launch
                </Text>
                <Text id="restore-tabs-description" size="xs" c="dimmed">
                  When off, the app starts with no tabs open, pinned ones included, and pipeline
                  changes that were never saved are lost with them.
                </Text>
              </Stack>
              <Switch
                aria-label="Reopen tabs on launch"
                aria-describedby="restore-tabs-description"
                checked={restoreTabs}
                onChange={(e) => void handleRestoreTabs(e.currentTarget.checked)}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Connect on launch
                </Text>
                <Text id="connect-on-launch-description" size="xs" c="dimmed">
                  Connects the tab in front when the app starts. When off, your tabs come back
                  without connecting.
                </Text>
              </Stack>
              <Switch
                aria-label="Connect on launch"
                aria-describedby="connect-on-launch-description"
                checked={connectOnLaunch}
                onChange={(e) => void handleConnectOnLaunch(e.currentTarget.checked)}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Confirm destructive scripts
                </Text>
                <Text id="confirm-destructive-description" size="xs" c="dimmed">
                  Ask before a script runs that calls deleteMany with no filter (also inside bulkWrite),
                  drop, dropCollection or dropDatabase. A text check only, not a guarantee: it cannot see a
                  filter built at run time.
                </Text>
              </Stack>
              <Switch
                aria-label="Confirm destructive scripts"
                aria-describedby="confirm-destructive-description"
                checked={confirmDestructive}
                onChange={(e) => void handleConfirmDestructive(e.currentTarget.checked)}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Warn when pasting a value copied from another connection
                </Text>
                <Text id="cross-paste-description" size="xs" c="dimmed">
                  Connections reach separate servers, so an id copied on one finds nothing, or the wrong
                  document, on another. The warning shows under the query you pasted into; the paste is
                  never blocked.
                </Text>
              </Stack>
              <Switch
                aria-label="Warn when pasting a value copied from another connection"
                aria-describedby="cross-paste-description"
                checked={crossPasteWarning}
                onChange={(e) => void handleCrossPasteWarning(e.currentTarget.checked)}
              />
            </Group>
          </Section>

          <Section value="agents">
            {/* Mounted on demand: it subscribes to main's state only while open. */}
            {section === 'agents' && <AgentAccessSection onLeave={close} />}
          </Section>

          <Section value="about">
            {/* Mounted on demand: it needs the What's new provider, and its clock ticks only while it is open. */}
            {section === 'about' && <AboutUpdatesSection />}
          </Section>

          <Section value="maintenance">
            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  First steps
                </Text>
                <Text size="xs" c="dimmed">
                  A short list of things to try, in the sidebar.
                </Text>
              </Stack>
              <Button
                variant="default"
                size="compact-xs"
                onClick={() => {
                  showFirstSteps();
                  notify.success(FIRST_STEPS_BACK);
                }}
              >
                Show first steps
              </Button>
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Hints
                </Text>
                <Text size="xs" c="dimmed">
                  Re-enable contextual tips you've dismissed.
                </Text>
              </Stack>
              <Button
                variant="default"
                size="compact-xs"
                onClick={handleResetHints}
                disabled={resetting}
              >
                {resetting ? 'Resetting…' : 'Reset hints'}
              </Button>
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Verbose logging
                </Text>
                <Text id="verbose-logging-description" size="xs" c="dimmed">
                  For a bug report. While on, the log holds your document contents, filters and shell
                  input. Saved connection secrets stay out, but a password in your data or typed into a
                  query, the Shell or a script can be in it. Turn it off once you have reproduced the
                  problem.
                </Text>
              </Stack>
              <Switch
                aria-label="Verbose logging"
                aria-describedby="verbose-logging-description"
                checked={verbose}
                onChange={(e) => handleVerbose(e.currentTarget.checked)}
              />
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Diagnostic bundle
                </Text>
                <Text size="xs" c="dimmed">
                  Export recent logs and redacted connection metadata for support.
                </Text>
              </Stack>
              <Button
                variant="default"
                size="compact-xs"
                onClick={handleExportDiagnostic}
                disabled={exporting}
              >
                {exporting ? 'Exporting…' : 'Export bundle'}
              </Button>
            </Group>

            <Group justify="space-between" align="flex-start" wrap="nowrap">
              <Stack gap="var(--atelier-gap-xs)" style={{ flex: 1 }}>
                <Text size="sm" fw={600}>
                  Value suggestions
                </Text>
                <Text size="xs" c="dimmed">
                  Forget values typed into the builder's condition rows.
                </Text>
              </Stack>
              <Button
                variant="default"
                size="compact-xs"
                onClick={handleClearValueHistory}
                disabled={clearingValues}
              >
                {clearingValues ? 'Clearing…' : 'Clear value history'}
              </Button>
            </Group>

            {columnKeyProtected !== null && (
              <Stack gap="var(--atelier-gap-xs)">
                <Text size="sm" fw={600}>
                  Local data protection
                </Text>
                {/* Never calls the data encrypted when the key sits beside it: that would oversell it. */}
                <Text size="xs" c="dimmed" data-testid="local-data-protection">
                  {columnKeyProtected
                    ? 'Saved queries, query history, value suggestions, the audit log, open tabs, notes, and what Agents read, proposed and ran are encrypted on disk with a key held by the OS keychain.'
                    : 'No OS keychain is available, so the key for saved queries, query history, value suggestions, the audit log, open tabs, notes, and what Agents read, proposed and ran is stored unprotected next to them. Anyone who can read your user data folder can read them.'}
                </Text>
              </Stack>
            )}
          </Section>
        </div>
      </Tabs>

      <Group justify="flex-end" mt="md">
        <Button variant="subtle" size="compact-xs" onClick={close}>
          Close
        </Button>
      </Group>
    </Modal>
  );
}
