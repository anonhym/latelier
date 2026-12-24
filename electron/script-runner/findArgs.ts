import { FIND_OPTION_NAMES, misplacedOptionsText } from '../../src/utils/findOptionNames.ts';
import { ValidationError } from '../errors.ts';

/**
 * `find`/`findOne` take `(filter, projection, options)`, as in mongosh, while
 * the driver takes `(filter, options)`. This turns one into the other.
 *
 * Scripts used to be written the driver's way, and `find({}, { limit: 20 })`
 * read as a projection would quietly return everything. So a second argument
 * that can only be options is refused, and one that could be either runs as a
 * projection with a notice.
 */

export interface DriverFindArgs {
  args: unknown[];
  /** Something the user should be told although the call goes ahead. */
  notice?: string;
}

export function driverFindArgs(method: 'find' | 'findOne', given: readonly unknown[]): DriverFindArgs {
  const [filter, projection, options] = given;
  if (projection === undefined || projection === null) {
    return { args: options === undefined ? [filter] : [filter, options] };
  }
  const args = [filter, { ...(options as object | undefined), projection }];
  if (options !== undefined) return { args };

  const keys = Object.keys(projection);
  if (keys.length === 0 || !keys.every((key) => FIND_OPTION_NAMES.has(key))) return { args };

  const text = misplacedOptionsText(method, keys);
  if (!Object.values(projection).every(isFlag)) throw new ValidationError(text);
  return { args, notice: `NOTE: ${text}` };
}

/** A value that includes or excludes a field, so the key may well be a field's name. */
function isFlag(value: unknown): boolean {
  return value === 0 || value === 1 || typeof value === 'boolean';
}
