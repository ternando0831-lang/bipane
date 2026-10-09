// 中身が同じファイルを探す (dupes.ts): its sieves' grouping, pure (the tests read it).

/** Group the items by `key`, keeping only the groups of two or more (in the order they first came) */
export function groupsOf<T>(items: T[], key: (x: T) => string): T[][] {
  const by = new Map<string, T[]>()
  for (const x of items) {
    const k = key(x)
    const g = by.get(k)
    if (g) g.push(x)
    else by.set(k, [x])
  }
  return [...by.values()].filter((g) => g.length > 1)
}
