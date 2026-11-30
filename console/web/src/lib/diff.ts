export type DiffLine = { op: ' ' | '+' | '-'; text: string; a?: number; b?: number }

/** A line diff (LCS). App files are small, so O(n*m) is fine. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before ? before.replace(/\n$/, '').split('\n') : []
  const b = after ? after.replace(/\n$/, '').split('\n') : []
  const n = a.length, m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: DiffLine[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ op: ' ', text: a[i], a: ++i, b: ++j }) }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ op: '-', text: a[i], a: ++i }) }
    else { out.push({ op: '+', text: b[j], b: ++j }) }
  }
  while (i < n) out.push({ op: '-', text: a[i], a: ++i })
  while (j < m) out.push({ op: '+', text: b[j], b: ++j })
  return out
}

export function diffStats(d: DiffLine[]) {
  return { add: d.filter(l => l.op === '+').length, del: d.filter(l => l.op === '-').length }
}
