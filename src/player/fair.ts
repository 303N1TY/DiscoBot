/**
 * File équitable : les demandes alternent entre les personnes (A, B, C, A, B...).
 * On insère chaque nouveau morceau à la fin du « tour » qui lui revient, sans toucher
 * à l'ordre existant (les déplacements manuels sont respectés).
 */
export function fairInsert<T>(queue: T[], items: T[], keyOf: (it: T) => string, currentKey?: string): void {
  for (const it of items) {
    const key = keyOf(it);
    const counts = new Map<string, number>();
    if (currentKey !== undefined) counts.set(currentKey, 1);
    const rounds = queue.map((q) => {
      const k = keyOf(q);
      const r = counts.get(k) ?? 0;
      counts.set(k, r + 1);
      return r;
    });
    const mine = counts.get(key) ?? 0;
    let at = 0;
    for (let i = 0; i < rounds.length; i++) if (rounds[i]! <= mine) at = i + 1;
    queue.splice(at, 0, it);
  }
}
