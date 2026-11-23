import { describe, expect, it } from "vitest";
import { addProject, createProjectsStore, parseRepoInput, parseStoredProjects, projectId, removeProject } from "./projects";

describe("parseRepoInput", () => {
  it.each([
    ["vercel/next.js", "vercel", "next.js"],
    ["  calcom/cal.com  ", "calcom", "cal.com"],
    ["https://github.com/formbricks/formbricks", "formbricks", "formbricks"],
    ["https://github.com/formbricks/formbricks.git", "formbricks", "formbricks"],
    ["http://www.github.com/a-b/c_d/", "a-b", "c_d"],
    ["github.com/o/r", "o", "r"],
    ["https://github.com/o/r/tree/main/src?x=1#top", "o", "r"],
    ["git@github.com:owner/repo.git", "owner", "repo"],
  ])("accepts %s", (input, owner, name) => {
    expect(parseRepoInput(input)).toEqual({ ok: true, owner, name });
  });

  it.each([
    ["", /Enter a repository/],
    ["   ", /Enter a repository/],
    ["justaname", /owner\/name/],
    ["a/b/c", /owner\/name/],
    ["-bad/repo", /not a valid GitHub owner/],
    ["bad-/repo", /not a valid GitHub owner/],
    ["ba--d/repo", /not a valid GitHub owner/],
    ["has space/repo", /not a valid GitHub owner/],
    ["o/..", /not a valid repository name/],
    ["o/.", /not a valid repository name/],
    ["o/na me", /not a valid repository name/],
    ["https://gitlab.com/o/r", /Only GitHub/],
    ["ssh://git@example.com/o/r", /Only GitHub/],
    ["user@host:o/r", /Only GitHub/],
  ])("rejects %j with a specific reason", (input, reason) => {
    const r = parseRepoInput(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(reason);
  });

  it("rejects an owner longer than 39 characters", () => {
    expect(parseRepoInput(`${"a".repeat(40)}/r`).ok).toBe(false);
    expect(parseRepoInput(`${"a".repeat(39)}/r`).ok).toBe(true);
  });
});

describe("project list operations", () => {
  const now = new Date("2026-11-22T12:00:00.000Z");

  it("adds a project with a stable lower-case id", () => {
    const r = addProject([], "Vercel/Next.js", now);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.project).toEqual({ id: "vercel--next.js", owner: "Vercel", name: "Next.js", addedAt: now.toISOString() });
      expect(r.projects).toHaveLength(1);
    }
    expect(projectId("A", "B")).toBe("a--b");
  });

  it("refuses a duplicate regardless of case or URL form", () => {
    const first = addProject([], "vercel/next.js", now);
    if (!first.ok) throw new Error("setup");
    const dup = addProject(first.projects, "https://github.com/Vercel/Next.js.git", now);
    expect(dup).toEqual({ ok: false, reason: "Vercel/Next.js is already in your projects." });
  });

  it("returns invalid-input reasons from the parser", () => {
    expect(addProject([], "nope", now).ok).toBe(false);
  });

  it("removes by id and leaves the rest", () => {
    const a = addProject([], "a/one", now);
    const b = a.ok ? addProject(a.projects, "b/two", now) : a;
    if (!b.ok) throw new Error("setup");
    expect(removeProject(b.projects, "a--one").map((p) => p.id)).toEqual(["b--two"]);
    expect(removeProject(b.projects, "missing")).toHaveLength(2);
  });
});

describe("stored projects", () => {
  const good = { v: 1, projects: [{ id: "a--b", owner: "a", name: "b", addedAt: "2026-11-22T12:00:00.000Z" }] };

  it("accepts a valid document and rejects anything else", () => {
    expect(parseStoredProjects(good)).toEqual({ projects: good.projects });
    expect(parseStoredProjects({ v: 2, projects: [] })).toBeNull();
    expect(parseStoredProjects({ v: 1, projects: [{ id: "x" }] })).toBeNull();
    expect(parseStoredProjects({ v: 1, projects: [{ ...good.projects[0], addedAt: "yesterday" }] })).toBeNull();
    expect(parseStoredProjects(null)).toBeNull();
    expect(parseStoredProjects([good.projects[0], good.projects[0]])).toBeNull();
  });

  it("rejects duplicate ids", () => {
    expect(parseStoredProjects({ v: 1, projects: [good.projects[0], good.projects[0]] })).toBeNull();
  });

  it("round-trips through the store in the versioned shape", () => {
    const data: Record<string, string> = {};
    const storage = { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: () => undefined };
    const store = createProjectsStore(() => storage);
    store.set({ projects: good.projects });
    expect(JSON.parse(data["sd.projects.v1"] ?? "null")).toEqual(good);
    const again = createProjectsStore(() => storage);
    expect(again.get()).toEqual({ projects: good.projects });
  });
});
