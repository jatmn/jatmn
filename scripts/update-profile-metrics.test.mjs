import assert from "node:assert/strict";
import { mkdtemp, mkdir, copyFile, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "bun:test";

const readmeTemplate = ["profile:upstream", "profile:projects", "profile:factorio", "profile:activity"]
  .map((name) => `## ${name}\n<!-- ${name}:start -->\nstale\n<!-- ${name}:end -->\n`)
  .join("\n");

// Simulated GitHub GraphQL and Factorio mod portal responses for the production script.
const githubMock = `
import assert from "node:assert/strict";
const repo = (name, visibility = "PUBLIC") => ({
  nameWithOwner: name, url: "https://github.com/" + name, owner: { login: name.split("/")[0] },
  visibility, isPrivate: visibility === "PRIVATE",
});
const group = (name, totalCount, visibility) => ({ repository: repo(name, visibility), contributions: { totalCount } });
const owned = (name, extra = {}) => ({
  name: name.split("/")[1], nameWithOwner: name, url: "https://github.com/" + name, description: name + " description",
  homepageUrl: null, isFork: false, isArchived: false, visibility: "PUBLIC", latestRelease: null, parent: null, ...extra,
});
const fork = (parent) => owned("jatmn/fork-of-" + parent.split("/")[1], { isFork: true, parent: { nameWithOwner: parent, url: "https://github.com/" + parent } });
const totals = { totalCommitContributions: 11, totalPullRequestContributions: 7,
  totalPullRequestReviewContributions: 2, totalIssueContributions: 0,
  totalRepositoriesWithContributedCommits: 2 };
const byType = {
  commitContributionsByRepository: [group("jatmn/jModGuard", 600), group("jatmn/Deneb", 300), group("jatmn/jatmn", 50),
    group("jatmn/jatz-distribution", 90), group("jatmn/private", 999, "PRIVATE"), group("jatmn/old-fork", 400)],
  pullRequestContributionsByRepository: [group("jatmn/jModGuard", 100), group("Twigpine/openclaude", 30),
    group("mrdoob/three.js", 3), group("techbreww/docs", 5), group("Ultimaker/CuraEngine", 12)],
  pullRequestReviewContributionsByRepository: [group("Twigpine/openclaude", 70), group("joeltelling/print-farm-manager", 14)],
  issueContributionsByRepository: [{ repository: null, contributions: { totalCount: 5 } }],
};
const counts = {
  "Twigpine/openclaude": { merged: 298, reviewed: 584, open: 0 },
  "Ultimaker/CuraEngine": { merged: 0, reviewed: 0, open: 11 },
  "joeltelling/print-farm-manager": { merged: 0, reviewed: 14, open: 0 },
  "mrdoob/three.js": { merged: 3, reviewed: 0, open: 0 },
};
const day = { totalCommitContributions: 4, totalPullRequestContributions: 2, totalPullRequestReviewContributions: 1 };
let ownedPages = 0;
globalThis.fetch = async (url, options) => {
  if (String(url).startsWith("https://mods.factorio.com/api/mods/")) {
    const id = decodeURIComponent(String(url).split("/").at(-1));
    if (process.env.PORTAL_DOWN === id) return { ok: false, status: 503, json: async () => ({}) };
    const portal = {
      "jatz-distribution": { title: "Jat'z Distribution", owner: "jatmn", downloads_count: 225, releases: [{ version: "0.1.10", released_at: "2026-11-17" }, { version: "0.1.9", released_at: "2026-11-01" }] },
      Yuoki: { title: "Yuoki Industries", owner: "YuokiTani", downloads_count: 36756, releases: [{ version: "1.3.2", released_at: "2026-11-22" }] },
    }[id];
    return { ok: Boolean(portal), status: portal ? 200 : 404, json: async () => portal };
  }
  assert.equal(url, "https://api.github.com/graphql");
  const { query, variables } = JSON.parse(options.body);
  let data;
  if (query.includes("query Profile(")) {
    data = { user: { login: "jatmn", followers: { totalCount: 1 }, following: { totalCount: 1 }, repositories: { totalCount: 4 } } };
  } else if (query.includes("query RepoContributions(")) {
    const field = Object.keys(byType).find((key) => query.includes(key));
    data = { user: { contributionsCollection: { [field]: byType[field] } } };
  } else if (query.includes("query OwnedRepos(")) {
    assert.match(query, /ownerAffiliations: OWNER/);
    assert.match(query, /privacy: PUBLIC/);
    assert.equal(variables.after, ownedPages === 0 ? null : "next-page");
    const nodes = ownedPages++ === 0
      ? [owned("jatmn/jModGuard", { latestRelease: { tagName: "v0.2.3", url: "https://github.com/jatmn/jModGuard/releases/tag/v0.2.3" } }),
        owned("jatmn/Deneb", { homepageUrl: "Deneb3D.dev", latestRelease: { tagName: "get-started", url: "x" } }),
        owned("jatmn/jatmn"), owned("jatmn/jatz-distribution"), owned("jatmn/old-fork", { isFork: true })]
      : [fork("Twigpine/openclaude"), fork("Ultimaker/CuraEngine"), fork("joeltelling/print-farm-manager"), fork("techbreww/docs")];
    data = { user: { repositories: { nodes, pageInfo: { hasNextPage: ownedPages === 1, endCursor: "next-page" } } } };
  } else if (query.includes("query MergedPullRequests(")) {
    assert.match(variables.query, /is:pr is:merged author:jatmn is:public -user:jatmn -user:techbreww -user:joeltelling/);
    data = { search: { issueCount: 301, pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [{ repository: repo("Twigpine/openclaude") }, { repository: repo("mrdoob/three.js") }, {}] } };
  } else if (query.includes("query ReviewedTotal(")) {
    assert.match(variables.query, /reviewed-by:jatmn -author:jatmn is:public -user:jatmn -user:techbreww -user:joeltelling/);
    data = { search: { issueCount: 1041 } };
  } else if (query.includes("query UpstreamCounts")) {
    data = {};
    for (const [, alias, owner, name] of query.matchAll(/(repo\\d+): repository\\(owner: "([^"]+)", name: "([^"]+)"\\)/g)) {
      data[alias] = { nameWithOwner: owner + "/" + name, url: "https://github.com/" + owner + "/" + name, description: "Upstream | <project>", isPrivate: false };
    }
    for (const [, kind, index, q] of query.matchAll(/(merged|reviewed|open)(\\d+): search\\(type: ISSUE, query: "repo:([^ ]+) /g)) {
      data[kind + index] = { issueCount: counts[q]?.[kind] ?? 0 };
    }
  } else if (query.includes("query ProjectCommits")) {
    data = {};
    for (const [, alias] of query.matchAll(/(p\\d+): repository/g)) {
      data[alias] = { defaultBranchRef: { target: { history: { totalCount: alias === "p0" ? 712 : 356 } } } };
    }
  } else if (query.includes("query ContributionCalendar(")) {
    data = { user: { recentContributions: { contributionCalendar: { weeks: [{ contributionDays: [{ date: "2026-09-28", contributionCount: 3 }, { date: "2026-09-29", contributionCount: 3 }] }] } } } };
  } else if (query.includes("query ContributionWindow(")) {
    data = { user: { last30Contributions: totals } };
  } else if (query.includes("query DailyActivity(")) {
    data = { user: { day0: day, day1: { ...day, totalCommitContributions: 9 } } };
  } else {
    assert.match(query, /query ContributionTotals\\(/);
    data = { user: { contributionsCollection: totals } };
  }
  return { ok: true, json: async () => ({ data }) };
};
`;

const config = `
export const header = { name: "JATMN", title: "Hardware, software, common sense", highlights: ["openclaude", "jModGuard"], tags: ["Agents"], location: "SoCal", website: "jat.mn" };
export const excludedOwners = ["techbreww", "joeltelling"];
export const upstream = { "Twigpine/openclaude": { role: "Maintainer", focus: "Provider shims" } };
export const projects = {
  "jatmn/jModGuard": { emoji: "🛡️", color: "purple", about: "Discord moderation bot" },
  "jatmn/Deneb": { emoji: "🖨️", color: "amber" },
};
export const factorioMods = [
  { id: "jatz-distribution", group: "own", repo: "jatmn/jatz-distribution", about: "Freight trucks" },
  { id: "Yuoki", group: "yuoki", repo: "jatmn/Yuoki-Factorio-2.x", title: "Yuoki Industries" },
];
export const focusAreas = [
  { key: "agents", label: "Coding agents", owners: ["Twigpine"] },
  { key: "jmodguard", label: "jModGuard", repos: ["jatmn/jModGuard"], note: "Discord moderation bot" },
  { key: "games", label: "Games", factorio: true },
];
export const limits = { upstream: 6, upstreamAlso: 6, projects: 6 };
`;

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "profile-metrics-"));
  await mkdir(join(dir, "scripts"));
  await copyFile(new URL("./update-profile-metrics.mjs", import.meta.url), join(dir, "scripts/update.mjs"));
  await writeFile(join(dir, "scripts/profile-config.mjs"), config);
  await writeFile(join(dir, "github.mjs"), githubMock);
  await writeFile(join(dir, "README.md"), readmeTemplate);
  const run = (env = {}) => spawnSync(process.execPath, ["--preload", join(dir, "github.mjs"), join(dir, "scripts/update.mjs")], {
    env: { ...process.env, GITHUB_TOKEN: "fixture-token", GITHUB_LOGIN: "jatmn", ...env },
    encoding: "utf8",
  });
  const read = (path) => readFile(join(dir, path), "utf8");
  return { dir, run, read };
}

test("README sections link contributions, render dual-ratio LED meters, and follow privacy/exclusion rules", async () => {
  const { dir, run, read } = await setup();
  try {
    // Seed a stale bar SVG to verify unused bars are pruned on regeneration.
    await mkdir(join(dir, "assets/bars"), { recursive: true });
    await writeFile(join(dir, "assets/bars/stale-unused.svg"), "<svg/>");

    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const readme = await read("README.md");
    const metrics = JSON.parse(await read("assets/profile-metrics.json"));

    // Upstream: linked merged and reviewed PR searches with dual-ratio authored/reviewed LED bar.
    assert.match(readme, /\[`Twigpine\/openclaude`\]\(https:\/\/github\.com\/Twigpine\/openclaude\)<br><sub>Maintainer · Provider shims<\/sub> \| <img src="\.\/assets\/bars\/dual-3-7\.svg" width="78" height="9" alt="298 authored, 584 reviewed">/);
    assert.ok(readme.includes("[298 merged ↗](https://github.com/Twigpine/openclaude/pulls?q=is%3Apr+is%3Amerged+author%3Ajatmn)"));
    assert.ok(readme.includes("[584 reviewed ↗](https://github.com/Twigpine/openclaude/pulls?q=is%3Apr+reviewed-by%3Ajatmn+-author%3Ajatmn)"));
    assert.ok(readme.includes("[Ultimaker/CuraEngine](https://github.com/Ultimaker/CuraEngine/pulls?q=is%3Apr+author%3Ajatmn) (11 open PRs)"));
    assert.ok(readme.includes("Mix: blue = authored, green = reviewed"));
    for (const hidden of ["three.js", "joeltelling/print-farm-manager", "techbreww/docs", "jatmn/private", "stale"]) {
      assert.ok(!readme.includes(hidden), `${hidden} should not appear in the README`);
    }
    assert.deepEqual(metrics.upstream.totals, { merged: 301, reviewed: 1041 });

    // Projects: ranked by past-year contributions with proportional LED meters.
    assert.deepEqual(metrics.projects.map((project) => project.name), ["jModGuard", "Deneb"]);
    assert.match(readme, /🛡️ \[`jModGuard`\]\(https:\/\/github\.com\/jatmn\/jModGuard\)<br><sub>Discord moderation bot<\/sub> \| <img src="\.\/assets\/bars\/led-purple-10\.svg" width="78" height="9" alt="712 commits"> \| 712 \| \[v0\.2\.3\]/);
    assert.match(readme, /🖨️ \[`Deneb`\][^\n]*\| <img src="\.\/assets\/bars\/led-amber-5\.svg" width="78" height="9" alt="356 commits"> \| 356 \| \[site ↗\]\(https:\/\/Deneb3D\.dev\) \|/);

    // Factorio: live downloads, latest portal release, and share LED meters.
    assert.ok(readme.includes('| [**Jat\'z Distribution**](https://mods.factorio.com/mod/jatz-distribution) <sub>· [source](https://github.com/jatmn/jatz-distribution)</sub><br><sub>Freight trucks</sub> | <img src="./assets/bars/led-cyan-10.svg" width="78" height="9" alt="225 downloads"> | 225 | [v0.1.10](https://mods.factorio.com/mod/jatz-distribution/changelog) |'));
    assert.ok(readme.includes("suite by [YuokiTani](https://mods.factorio.com/user/YuokiTani) for Factorio 2.1 (36,756 downloads across 1 mod)"));

    // Generated LED bars exist and stale bar was pruned.
    const barEntries = (await readdir(join(dir, "assets/bars"))).sort();
    assert.deepEqual(barEntries, [
      "dual-3-7.svg",
      "led-amber-10.svg",
      "led-amber-5.svg",
      "led-cyan-10.svg",
      "led-purple-10.svg",
    ]);
    const dualBar = await read("assets/bars/dual-3-7.svg");
    assert.equal((dualBar.match(/fill="#2f81f7"/g) ?? []).length, 3);
    assert.equal((dualBar.match(/fill="#3fb950"/g) ?? []).length, 7);

    // Focus areas count only public, non-blocked repositories outside the profile repo.
    assert.deepEqual(metrics.focusAreas.map(({ key, contributions }) => [key, contributions]),
      [["jmodguard", 700], ["agents", 100], ["games", 90], ["other", 715]]);

    // Dual dark/light cockpit SVGs render ratio pill, KPIs, donut, and velocity metrics.
    const headerDark = await read("assets/profile-header-dark.svg");
    const headerLight = await read("assets/profile-header-light.svg");
    assert.match(headerDark, />3\.5× REVIEW-TO-PR RATIO<\/text>/);
    assert.match(headerDark, />301<\/text>/);
    assert.match(headerDark, />1,041<\/text>/);
    assert.match(headerDark, />37\.0k<\/text>/);
    assert.match(headerDark, /#131922/);
    assert.match(headerLight, /#f6f8fa/);

    const metricsDark = await read("assets/profile-metrics-dark.svg");
    const metricsLight = await read("assets/profile-metrics-light.svg");
    assert.match(metricsDark, /Where my time goes · 12m/);
    assert.match(metricsDark, />1,605<\/text>/);
    assert.match(metricsDark, /Coding agents<\/text>\s*<text[^>]*>6%<\/text>/);
    assert.match(metricsDark, />11<\/tspan>/);
    assert.match(metricsDark, /SEP 29 · 12/);
    assert.match(metricsLight, /#f6f8fa/);
    assert.equal(metrics.contributionTrends.last60Days[1].commits, 9);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unavailable mod portal entry keeps its previous counts", async () => {
  const { dir, run, read } = await setup();
  try {
    assert.equal(run().status, 0);
    const result = run({ PORTAL_DOWN: "Yuoki" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Factorio mod Yuoki is unavailable \(HTTP 503\); keeping the previous counts\./);
    assert.ok((await read("README.md")).includes("[**Yuoki Industries**](https://mods.factorio.com/mod/Yuoki) <sub>· [source](https://github.com/jatmn/Yuoki-Factorio-2.x)</sub> | <img src=\"./assets/bars/led-amber-10.svg\" width=\"78\" height=\"9\" alt=\"36,756 downloads\"> | 36,756 | [v1.3.2]"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("missing README markers fail without rewriting any output", async () => {
  const { dir, run, read } = await setup();
  try {
    await writeFile(join(dir, "README.md"), "# no markers\n");
    const result = run();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /README\.md is missing the <!-- profile:upstream:start -->/);
    assert.equal(await read("README.md"), "# no markers\n");
    await assert.rejects(read("assets/profile-metrics.json"));
    await assert.rejects(readdir(join(dir, "assets/bars")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
