import type { Lane } from "./workspaceTypes";

export type WorkbenchTab = "overview" | "planning" | "changes" | "verification";
type Navigation = { tab: WorkbenchTab; repositoryId: string };
type Position = { top: number; left: number };
const prefix = "wts.return.v1.";

export function readFilter(): Lane | "all" {
  try {
    const value = localStorage.getItem(prefix + "filter");
    if (value === "planned" || value === "active" || value === "attention" || value === "suspended") return value;
  } catch { /* Storage can be unavailable. */ }
  return "all";
}

export function saveFilter(filter: Lane | "all") {
  try { localStorage.setItem(prefix + "filter", filter); } catch { /* Keep the current selection in memory. */ }
}

class ReturnCache<T> {
  private readonly entries = new Map<string, T>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly key: string, private readonly limit: number,
    decode: (value: Record<string, unknown>) => T | undefined) {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (!Array.isArray(saved)) return;
      for (const pair of saved.slice(-limit)) {
        if (!Array.isArray(pair)) continue;
        const [id, raw] = pair;
        if (typeof id !== "string" || id.length > 512 || !raw || typeof raw !== "object") continue;
        const value = decode(raw);
        if (value) this.entries.set(id, value);
      }
    } catch { /* Discard malformed or inaccessible state. */ }
  }

  get(id: string) { return this.entries.get(id); }

  set(id: string, value: T) {
    this.entries.delete(id);
    this.entries.set(id, value);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
    if (this.timer === undefined) this.timer = setTimeout(this.flush, 150);
  }

  delete(id: string) {
    this.entries.delete(id);
    this.persist();
  }

  deletePrefix(start: string) {
    for (const id of this.entries.keys()) if (id.startsWith(start)) this.entries.delete(id);
    this.persist();
  }

  flush = () => {
    if (this.timer !== undefined) this.persist();
  };

  private persist() {
    clearTimeout(this.timer);
    this.timer = undefined;
    try { localStorage.setItem(this.key, JSON.stringify([...this.entries])); } catch { /* Keep the memory cache. */ }
  }
}

export function createReturnState() {
  const navigation = new ReturnCache<Navigation>(prefix + "navigation", 24, ({ tab, repositoryId }) => {
    if (tab !== "overview" && tab !== "changes" && tab !== "planning" && tab !== "verification") return;
    if (typeof repositoryId === "string" && repositoryId.length <= 512) return { tab, repositoryId };
  });
  const scroll = new ReturnCache<Position>(prefix + "scroll", 96, ({ top, left }) => {
    if (typeof top === "number" && typeof left === "number" && Number.isFinite(top) && Number.isFinite(left)) return { top, left };
  });
  const flush = () => { navigation.flush(); scroll.flush(); };
  return { navigation, scroll, flush };
}
