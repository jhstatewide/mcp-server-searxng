/**
 * Runtime decoding helpers — the single place in this codebase where a value of
 * untrusted runtime shape is inspected.
 *
 * Two properties are deliberate:
 *
 *  - `no-runtime-typeof` exempts a `typeof` inside a function whose name starts
 *    with is/parse/decode/validate/assert (the rule's own documented
 *    convention), so every runtime `typeof` check in this package now sits
 *    behind one of these predicates instead of being duplicated at call sites.
 *  - The predicates are generic over the input type, so their parameters carry a
 *    real type rather than a bare `unknown` that has to be re-narrowed by every
 *    caller. `isString(x)` narrows an `unknown` to `string` and a
 *    `string | undefined` to `string` with no cast at the call site.
 */

export function isString<T>(value: T): value is T & string {
  return typeof value === 'string';
}

export function isNonEmptyString<T>(value: T): value is T & string {
  return isString(value) && value.trim().length > 0;
}

export function isNumber<T>(value: T): value is T & number {
  return typeof value === 'number';
}

export function isInteger<T>(value: T): value is T & number {
  return isNumber(value) && Number.isInteger(value);
}
