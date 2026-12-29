/**
 * The hidden series after a legend click. A click shows only the clicked
 * series, or every series if it was already the only one shown. A
 * shift-click with every series shown hides the clicked one; otherwise it
 * toggles the clicked series alongside the ones already shown.
 */
export function legendClick(
  keys: readonly string[],
  hidden: ReadonlySet<string>,
  key: string,
  additive: boolean,
): ReadonlySet<string> {
  const visible = keys.filter((k) => !hidden.has(k));
  if (!additive) {
    const onlyThisShown = visible.length === 1 && visible[0] === key;
    return onlyThisShown ? new Set() : new Set(keys.filter((k) => k !== key));
  }
  if (visible.length === keys.length) return new Set([key]);
  const next = new Set(keys.filter((k) => hidden.has(k)));
  if (!next.delete(key)) next.add(key);
  return next.size === keys.length ? new Set() : next;
}
