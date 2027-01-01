import { ActionIcon, Button, Tooltip } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { useTimeZone } from '../../state/timeZone';
import { isSecretFieldPath } from '../../utils/secretFieldPath';
import {
  summarizeValues,
  valueFilterNode,
  valueText,
  type FieldValues,
  type SampledValue,
} from './schemaValues';
import type { FilterNode } from '@shared/types';

interface Props {
  path: string;
  /** Undefined when the sample's values are not in memory (a restored tab). */
  values: ReadonlyMap<string, FieldValues> | undefined;
  sampling: boolean;
  onResample: () => void;
  onFilterValue?: (node: FilterNode) => void;
}

/** What an opened schema row shows (W16 §17). */
export function SchemaValuesPanel({ path, values, sampling, onResample, onFilterValue }: Props) {
  const T = themeVars;
  const timeZone = useTimeZone();
  const note = (text: string) => <div style={{ color: T.textMuted }}>{text}</div>;

  if (isSecretFieldPath(path)) return note('Values are hidden because this field is named like a secret.');
  if (!values) {
    return (
      <div style={{ display: 'flex', gap: T.gapSm, alignItems: 'center' }}>
        {note('Values are not saved with the tab.')}
        <Button size="compact-xs" variant="subtle" disabled={sampling} onClick={onResample}>
          Resample
        </Button>
      </div>
    );
  }
  const field = values.get(path);
  if (!field) return note('No values in the sample.');
  const { common, more, samples, allDifferent } = summarizeValues(field);

  const row = (v: SampledValue, i: number, share: boolean) => {
    const text = valueText(v, timeZone);
    const node = valueFilterNode(path, v);
    const percent = Math.round((v.count / field.total) * 100);
    return (
      <li key={i} style={{ display: 'flex', alignItems: 'center', gap: T.gapSm, minHeight: 22 }}>
        <code
          style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}
        >
          {text}
        </code>
        {share && (
          <>
            <div style={{ width: 80, height: 6, borderRadius: 3, background: T.surfaceRaised, flex: 'none' }}>
              <div style={{ width: `${percent}%`, height: '100%', borderRadius: 3, background: T.accent }} />
            </div>
            <span style={{ color: T.textMuted, fontVariantNumeric: 'tabular-nums', width: 36, textAlign: 'right' }}>
              {percent}%
            </span>
          </>
        )}
        {onFilterValue && node && (
          <Tooltip label="Filter by this value">
            <ActionIcon variant="subtle" size="xs" aria-label={`Filter by ${path} = ${text}`} onClick={() => onFilterValue(node)}>
              {I.filter}
            </ActionIcon>
          </Tooltip>
        )}
      </li>
    );
  };

  const column = (heading: string, list: SampledValue[], share: boolean, footer?: string) => (
    <section aria-label={heading} style={{ flex: '1 1 260px', minWidth: 0, maxWidth: 520 }}>
      <div style={{ fontSize: T.fsXs, fontWeight: 600, color: T.textMuted, marginBottom: 4 }}>{heading}</div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>{list.map((v, i) => row(v, i, share))}</ul>
      {footer && <div style={{ color: T.textMuted, fontSize: T.fsXs }}>{footer}</div>}
    </section>
  );

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: T.gapXl }}>
      {allDifferent ? (
        <div style={{ flex: 1, minWidth: 0 }}>
          {note('Every value is different')}
          {column('Samples', samples, false)}
        </div>
      ) : (
        <>
          {column(
            `${field.list ? 'Most common elements' : 'Most common'}, share of sampled values`,
            common,
            true,
            more > 0 ? `${more.toLocaleString('en-US')} more ${more === 1 ? 'value' : 'values'}` : undefined,
          )}
          {more > 0 && column('Samples', samples, false)}
        </>
      )}
    </div>
  );
}
