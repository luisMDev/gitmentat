import { describe, expect, test } from "bun:test";
import { groupIdentities, identityHandles } from "../src/shared/identity.ts";
import { rankContributors } from "../src/server/git/owners.ts";
import { repoContributors } from "../src/web/graph/contributors.ts";
import type { Commit } from "../src/shared/types.ts";

const group = (...ids: { name: string; email: string; login?: string | null }[]) => groupIdentities(ids);

describe("identity grouping", () => {
  test("two emails under the same name are one person", () => {
    const g = group({ name: "sam", email: "sam@work.example" }, { name: "sam", email: "sam.lee@home.example" });
    expect(g.get("sam@work.example")).toBe(g.get("sam.lee@home.example"));
  });

  test("the name ignores case and extra spaces", () => {
    const g = group({ name: "Ana  Ruiz", email: "ana@work.com" }, { name: "ana ruiz", email: "a.ruiz@home.org" });
    expect(g.get("ana@work.com")).toBe(g.get("a.ruiz@home.org"));
  });

  test("a GitHub noreply address joins the login and the email local part", () => {
    const g = group(
      { name: "Octo Cat", email: "583231+octocat@users.noreply.github.com" },
      { name: "The Octocat", email: "octocat@example.com" },
      { name: "octocat", email: "", login: "octocat" },
    );
    const k = g.get("octocat@example.com");
    expect(g.get("583231+octocat@users.noreply.github.com")).toBe(k);
    expect(g.get("octocat")).toBe(k);
  });

  test("grouping is transitive and the key prefers the smallest email", () => {
    // b shares a name with a, and an email local part with c.
    const g = group({ name: "Bo", email: "zed@x.com" }, { name: "Bo", email: "bo.chen@y.com" }, { name: "B. Chen", email: "bo.chen@z.com" });
    expect(new Set(g.values())).toEqual(new Set(["bo.chen@y.com"]));
  });

  test("different people stay apart, and generic handles never join", () => {
    const g = group({ name: "Ana Ruiz", email: "ana@example.com" }, { name: "Bo Chen", email: "bo@example.com" }, { name: "Admin", email: "admin@a.com" }, { name: "Admin", email: "admin@b.com" });
    expect(new Set(g.values()).size).toBe(4);
    expect(identityHandles({ name: "Admin", email: "root@a.com" })).toEqual([]);
  });
});

describe("one person with two emails", () => {
  let t = 100;
  const commit = (hash: string, author: string, authorEmail: string): Commit => ({ hash, parents: [], author, authorEmail, authorTime: t--, commitTime: t, subject: hash });
  const commits = [commit("c1", "sam", "sam@work.example"), commit("c2", "sam", "sam.lee@home.example"), commit("c3", "Ana Ruiz", "ana@example.com")];

  test("shows as one contributor chip", () => {
    const c = repoContributors(commits, []);
    expect(c.people.map((p) => [p.name, p.commits])).toEqual([
      ["sam", 2],
      ["Ana Ruiz", 1],
    ]);
    expect(c.keyOfCommit(commits[0]!)).toBe(c.keyOfCommit(commits[1]!));
  });

  test("counts once as a branch contributor", () => {
    const r = rankContributors(commits.map((c) => ({ name: c.author, email: c.authorEmail, time: c.authorTime })))!;
    expect(r.owner.name).toBe("sam");
    expect(r.owner.commits).toBe(2);
    expect(r.others.map((o) => o.name)).toEqual(["Ana Ruiz"]);
  });
});
