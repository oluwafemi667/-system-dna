import { describe, expect, it, vi } from "vitest";
import { createStore, type StorageLike } from "./store";

function memory(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => void (data[k] = v),
    removeItem: (k) => void delete data[k],
  };
}

const parseNum = (raw: unknown): number | null => (typeof raw === "number" ? raw : null);

describe("createStore", () => {
  it("returns the fallback when nothing is stored", () => {
    const s = createStore({ key: "k", fallback: 7, parse: parseNum, storage: () => memory() });
    expect(s.get()).toBe(7);
    expect(s.status()).toEqual({ persisted: true, corrupt: false });
  });

  it("reads stored values and persists writes", () => {
    const m = memory({ k: "12" });
    const s = createStore({ key: "k", fallback: 7, parse: parseNum, storage: () => m });
    expect(s.get()).toBe(12);
    s.set(20);
    expect(m.data.k).toBe("20");
    expect(s.get()).toBe(20);
  });

  it("ignores corrupt JSON and invalid shapes, and reports it", () => {
    for (const bad of ["{not json", '"a string"']) {
      const s = createStore({ key: "k", fallback: 7, parse: parseNum, storage: () => memory({ k: bad }) });
      expect(s.get()).toBe(7);
      expect(s.status().corrupt).toBe(true);
    }
  });

  it("keeps working in memory when storage is unavailable, and says it is not persisting", () => {
    const s = createStore({ key: "k", fallback: 1, parse: parseNum, storage: () => null });
    expect(s.get()).toBe(1);
    s.set(5);
    expect(s.get()).toBe(5);
    expect(s.status().persisted).toBe(false);
  });

  it("survives a storage that throws on read and on write", () => {
    const boom: StorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => undefined,
    };
    const s = createStore({ key: "k", fallback: 1, parse: parseNum, storage: () => boom });
    expect(s.get()).toBe(1);
    s.set(9);
    expect(s.get()).toBe(9);
    expect(s.status().persisted).toBe(false);
  });

  it("notifies subscribers on set and reload, and stops after unsubscribe", () => {
    const m = memory();
    const s = createStore({ key: "k", fallback: 1, parse: parseNum, storage: () => m });
    const listener = vi.fn();
    const off = s.subscribe(listener);
    s.set(2);
    expect(listener).toHaveBeenCalledTimes(1);
    m.data.k = "3";
    s.reload();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(s.get()).toBe(3);
    off();
    s.set(4);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("serves the fallback during server rendering", () => {
    const s = createStore({ key: "k", fallback: 42, parse: parseNum, storage: () => memory({ k: "1" }) });
    expect(s.getServerSnapshot()).toBe(42);
  });
});
