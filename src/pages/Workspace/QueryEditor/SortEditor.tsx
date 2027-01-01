import { FieldAutocompleteInput } from '../../../features/fieldSuggestions/FieldAutocompleteInput';
import { useCollectionWorkspace } from '../context';
import { useCrossPaste } from '../crossPaste';
import { useQueryEditor } from './context';
import { inputStyle } from './optionStyles';

/** The sort's editor, drawn in its pill's popover or in its grid cell. */
export function SortEditor({ inPill }: { inPill: boolean }) {
  const { state } = useCollectionWorkspace();
  const { suggestionContext, pillOf, noticeId, handleSortChange, handleSortBlur } = useQueryEditor();
  const onSortPaste = useCrossPaste('sort');
  const { builder } = state;

  return (
    <FieldAutocompleteInput
      value={builder.sort}
      onChange={handleSortChange}
      context={suggestionContext}
      mode="token"
      onBlur={handleSortBlur}
      onPaste={onSortPaste}
      placeholder='{"_id":-1}'
      dataTestid="query-bar-sort"
      ariaLabelledBy="query-bar-sort-label"
      ariaInvalid={pillOf('sort').status === 'invalid'}
      ariaDescribedBy={noticeId('sort')}
      style={inputStyle(inPill, pillOf('sort').status === 'invalid')}
    />
  );
}
