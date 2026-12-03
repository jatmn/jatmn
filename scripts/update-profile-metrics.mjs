import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import process from "node:process";
import * as config from "./profile-config.mjs";

const login = process.env.GITHUB_LOGIN || "jatmn";
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const rootDir = new URL("../", import.meta.url);
const outDir = new URL("assets/", rootDir);
const barsDir = new URL("bars/", outDir);
const readmeFile = new URL("README.md", rootDir);
const metricsFile = new URL("profile-metrics.json", outDir);
const now = new Date();
const from60 = startOfUtcDay(daysAgo(59));
const from30 = startOfUtcDay(daysAgo(29));
const to = now.toISOString();
const blockedOwners = new Set(config.excludedOwners.map((owner) => owner.toLowerCase()));
const searchScope = `is:public ${[login, ...config.excludedOwners].map((owner) => `-user:${owner}`).join(" ")}`;

const sans = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif";
const mono = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";

const themes = {
  dark: {
    card: "#131922",
    tile: "#0d121a",
    border: "#2b3441",
    fg: "#f0f6fc",
    mu: "#8b949e",
    c1: "#58a6ff",
    c2: "#bc8cff",
    c3: "#3fb950",
    c4: "#e3b341",
    c5: "#6e7681",
    c6: "#484f58",
    deltaBg: "rgba(63, 185, 80, 0.16)",
    deltaNegBg: "rgba(139, 148, 158, 0.16)",
    sprintBg: "rgba(188, 140, 255, 0.13)",
  },
  light: {
    card: "#f6f8fa",
    tile: "#ffffff",
    border: "#d0d7de",
    fg: "#1f2328",
    mu: "#59636e",
    c1: "#0969da",
    c2: "#8250df",
    c3: "#1a7f37",
    c4: "#bf8700",
    c5: "#6e7781",
    c6: "#afb8c1",
    deltaBg: "rgba(26, 127, 55, 0.12)",
    deltaNegBg: "rgba(89, 99, 110, 0.12)",
    sprintBg: "rgba(130, 80, 223, 0.10)",
  },
};

// High-contrast LED colors readable on both GitHub Light (#ffffff) and GitHub Dark (#0d1117).
const barPalette = {
  blue: "#2f81f7",
  purple: "#9a67ea",
  green: "#3fb950",
  amber: "#d29922",
  cyan: "#2ea8c9",
  slate: "#7d8590",
};

if (!token) {
  console.error("Set GITHUB_TOKEN or GH_TOKEN before running the profile metrics updater.");
  process.exit(1);
}

const profileQuery = `
query Profile($login: String!) {
  user(login: $login) {
    login
    name
    location
    websiteUrl
    followers { totalCount }
    following { totalCount }
    repositories(ownerAffiliations: OWNER, privacy: PUBLIC) { totalCount }
  }
}`;

const contributionTotalsQuery = `
query ContributionTotals($login: String!) {
  user(login: $login) {
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      totalRepositoriesWithContributedCommits
    }
  }
}`;

const contributionCalendarQuery = `
query ContributionCalendar($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    recentContributions: contributionsCollection(from: $from, to: $to) {
      contributionCalendar { weeks { contributionDays { date contributionCount } } }
    }
  }
}`;

const contributionWindowQuery = `
query ContributionWindow($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    last30Contributions: contributionsCollection(from: $from, to: $to) {
      totalCommitContributions
      totalPullRequestContributions
      totalPullRequestReviewContributions
      totalIssueContributions
      totalRepositoriesWithContributedCommits
    }
  }
}`;

// One query per contribution type keeps each request within GitHub's cost limits.
const contributionTypes = {
  commits: "commitContributionsByRepository",
  pullRequests: "pullRequestContributionsByRepository",
  reviews: "pullRequestReviewContributionsByRepository",
  issues: "issueContributionsByRepository",
};
const repoContributionsQuery = (field) => `
query RepoContributions($login: String!) {
  user(login: $login) {
    contributionsCollection {
      ${field}(maxRepositories: 100) {
        contributions { totalCount }
        repository { nameWithOwner url isPrivate visibility owner { login } }
      }
    }
  }
}`;

const ownedReposQuery = `
query OwnedRepos($login: String!, $after: String) {
  user(login: $login) {
    repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC) {
      nodes {
        name nameWithOwner url description homepageUrl isFork isArchived visibility
        latestRelease { tagName url }
        parent { nameWithOwner url }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const mergedSearchQuery = `
query MergedPullRequests($query: String!, $after: String) {
  search(type: ISSUE, query: $query, first: 100, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { repository { nameWithOwner url isPrivate owner { login } } } }
  }
}`;

const reviewedTotalQuery = `
query ReviewedTotal($query: String!) {
  search(type: ISSUE, query: $query, first: 0) { issueCount }
}`;

const profile = await graphql(profileQuery, { login });
const totals = await graphql(contributionTotalsQuery, { login });
const calendar = await graphql(contributionCalendarQuery, { login, from: from60, to });
const window = await graphql(contributionWindowQuery, { login, from: from30, to });
const repoContributions = await fetchRepoContributions();
const ownedRepos = await fetchOwnedRepos();
const mergedSearch = await fetchMergedPullRequests();
const reviewedTotal = (await graphql(reviewedTotalQuery, {
  query: `is:pr reviewed-by:${login} -author:${login} ${searchScope}`,
})).search.issueCount;

const user = profile.user && {
  ...profile.user,
  contributionsCollection: totals.user?.contributionsCollection,
  recentContributions: calendar.user?.recentContributions,
  last30Contributions: window.user?.last30Contributions,
};

async function graphql(query, variables) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "user-agent": "jatmn-profile-metrics",
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!response.ok) {
    throw new Error(`GitHub GraphQL request failed: ${response.status} ${response.statusText}`);
  }

  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((error) => error.message).join("; "));
  }

  return payload.data;
}
if (!user) {
  throw new Error(`GitHub user not found: ${login}`);
}

const dailyActivity = await fetchDailyActivity(
  extractDailyContributions(user.recentContributions.contributionCalendar, 60),
);
const upstream = await buildUpstream();
const projects = await buildProjects();
const previousMetrics = await readPreviousMetrics();
const factorio = await buildFactorio(previousMetrics?.factorio);
const focusAreas = buildFocusAreas();

const metrics = {
  login: user.login,
  name: user.name,
  location: user.location,
  websiteUrl: user.websiteUrl,
  followers: user.followers.totalCount,
  following: user.following.totalCount,
  publicRepos: user.repositories.totalCount,
  updatedAt: new Date().toISOString(),
  privacy: {
    contributionTotalsMayIncludePrivateActivity: true,
    repositoryDetailsArePublicOnly: true,
  },
  contributions: {
    totalCommitContributions: user.contributionsCollection.totalCommitContributions,
    totalPullRequestContributions: user.contributionsCollection.totalPullRequestContributions,
    totalPullRequestReviewContributions:
      user.contributionsCollection.totalPullRequestReviewContributions,
    totalIssueContributions: user.contributionsCollection.totalIssueContributions,
    totalRepositoriesWithContributedCommits:
      user.contributionsCollection.totalRepositoriesWithContributedCommits,
  },
  contributionWindows: {
    last30Days: {
      totalCommitContributions: user.last30Contributions.totalCommitContributions,
      totalPullRequestContributions: user.last30Contributions.totalPullRequestContributions,
      totalPullRequestReviewContributions:
        user.last30Contributions.totalPullRequestReviewContributions,
      totalIssueContributions: user.last30Contributions.totalIssueContributions,
      totalRepositoriesWithContributedCommits:
        user.last30Contributions.totalRepositoriesWithContributedCommits,
    },
  },
  contributionTrends: {
    last60Days: dailyActivity,
    last7Days: dailyActivity.slice(-7),
  },
  focusAreas,
  upstream,
  projects,
  factorio,
};

// Render everything before writing so a failure leaves the previous files intact.
const barFiles = new Map();
const renderedReadme = renderReadme(await readFile(readmeFile, "utf8"), metrics, barFiles);
const outputs = [
  [metricsFile, `${JSON.stringify(metrics, null, 2)}\n`],
  [new URL("profile-header-dark.svg", outDir), renderHeaderSvg(metrics, "dark")],
  [new URL("profile-header-light.svg", outDir), renderHeaderSvg(metrics, "light")],
  [new URL("profile-metrics-dark.svg", outDir), renderMetricsSvg(metrics, "dark")],
  [new URL("profile-metrics-light.svg", outDir), renderMetricsSvg(metrics, "light")],
  ...[...barFiles].map(([name, svg]) => [new URL(name, barsDir), svg]),
  [readmeFile, renderedReadme],
];

await mkdir(barsDir, { recursive: true });
for (const [file, content] of outputs) {
  await writeFile(file, content);
}
await pruneUnusedBars(barFiles);

async function pruneUnusedBars(activeBars) {
  const entries = await readdir(barsDir);
  await Promise.all(
    entries
      .filter((name) => name.endsWith(".svg") && !activeBars.has(name))
      .map((name) => rm(new URL(name, barsDir), { force: true })),
  );
}

async function fetchRepoContributions() {
  const byRepo = new Map();
  for (const [key, field] of Object.entries(contributionTypes)) {
    const data = await graphql(repoContributionsQuery(field), { login });
    for (const item of data.user?.contributionsCollection[field] ?? []) {
      const repo = item.repository;
      if (!isPublic(repo) || item.contributions.totalCount <= 0) continue;
      const current = byRepo.get(repo.nameWithOwner) ?? {
        nameWithOwner: repo.nameWithOwner,
        url: repo.url,
        owner: repo.owner?.login ?? repo.nameWithOwner.split("/")[0],
        commits: 0,
        pullRequests: 0,
        reviews: 0,
        issues: 0,
      };
      current[key] += item.contributions.totalCount;
      byRepo.set(repo.nameWithOwner, current);
    }
  }
  return byRepo;
}

async function fetchOwnedRepos() {
  const repos = [];
  let after = null;
  let page;
  do {
    const data = await graphql(ownedReposQuery, { login, after });
    page = data.user.repositories;
    repos.push(...page.nodes);
    after = page.pageInfo.endCursor;
  } while (page.pageInfo.hasNextPage);
  return repos;
}

async function fetchMergedPullRequests() {
  const query = `is:pr is:merged author:${login} ${searchScope}`;
  const repos = new Map();
  let after = null;
  let total = 0;
  let page;
  do {
    page = (await graphql(mergedSearchQuery, { query, after })).search;
    total = page.issueCount;
    for (const node of page.nodes) {
      if (node?.repository && isPublic(node.repository)) {
        repos.set(node.repository.nameWithOwner, node.repository.url);
      }
    }
    after = page.pageInfo.endCursor;
  } while (page.pageInfo.hasNextPage);
  return { total, repos };
}

async function fetchDailyActivity(days) {
  const result = [];
  // Scalar daily totals avoid pagination or inferring categories from calendar totals.
  // GitHub deduplicates reviewed PRs per query window; daily reviews are not additive
  // with the 30-day/year summary counts.
  for (let offset = 0; offset < days.length; offset += 10) {
    const batch = days.slice(offset, offset + 10);
    const fields = batch.map((day, index) => {
      const from = `${day.date}T00:00:00.000Z`;
      const end = `${day.date}T23:59:59.999Z`;
      const until = end < to ? end : to;
      return `day${index}: contributionsCollection(from: ${JSON.stringify(from)}, to: ${JSON.stringify(until)}) {
        totalCommitContributions
        totalPullRequestContributions
        totalPullRequestReviewContributions
      }`;
    }).join("\n");
    const data = await graphql(`query DailyActivity($login: String!) {
      user(login: $login) { ${fields} }
    }`, { login });
    result.push(...batch.map((day, index) => {
      const totals = data.user[`day${index}`];
      return {
        ...day,
        commits: totals.totalCommitContributions,
        pullRequests: totals.totalPullRequestContributions,
        reviews: totals.totalPullRequestReviewContributions,
      };
    }));
  }
  return result;
}

async function buildUpstream() {
  // Contribution history keeps upstream repositories after a fork is deleted; only show
  // repositories that are still forked (or owned) so deleted forks drop out.
  const retained = new Set();
  for (const repo of ownedRepos) {
    retained.add(repo.url);
    if (repo.parent) retained.add(repo.parent.url);
  }
  const candidates = new Map(mergedSearch.repos);
  for (const repo of repoContributions.values()) {
    if (repo.pullRequests + repo.reviews > 0) candidates.set(repo.nameWithOwner, repo.url);
  }
  const eligible = [...candidates]
    .filter(([name, url]) => !isExcluded(name) && retained.has(url))
    .map(([name]) => name);

  const repos = [];
  for (let offset = 0; offset < eligible.length; offset += 8) {
    const batch = eligible.slice(offset, offset + 8);
    const fields = batch.map((name, index) => {
      const [owner, repo] = name.split("/");
      const count = (alias, filter) => `${alias}${index}: search(type: ISSUE, query: ${JSON.stringify(`repo:${name} ${filter}`)}, first: 0) { issueCount }`;
      return `repo${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { nameWithOwner url description isPrivate }
        ${count("merged", `is:pr is:merged author:${login}`)}
        ${count("reviewed", `is:pr reviewed-by:${login} -author:${login}`)}
        ${count("open", `is:pr is:open author:${login}`)}`;
    }).join("\n");
    const data = await graphql(`query UpstreamCounts { ${fields} }`, {});
    batch.forEach((name, index) => {
      const repo = data[`repo${index}`];
      if (!repo || repo.isPrivate) return;
      const curated = config.upstream[repo.nameWithOwner] ?? {};
      repos.push({
        nameWithOwner: repo.nameWithOwner,
        url: repo.url,
        role: curated.role ?? "Contributor",
        focus: curated.focus ?? truncate(repo.description ?? "", 90),
        merged: data[`merged${index}`].issueCount,
        reviewed: data[`reviewed${index}`].issueCount,
        open: data[`open${index}`].issueCount,
      });
    });
  }

  const ranked = repos
    .filter((repo) => repo.merged + repo.reviewed > 0)
    .sort((a, b) => b.merged + b.reviewed - (a.merged + a.reviewed) || a.nameWithOwner.localeCompare(b.nameWithOwner));
  const featured = ranked.slice(0, config.limits.upstream);
  const also = [...ranked.slice(config.limits.upstream), ...repos.filter((repo) => repo.merged + repo.reviewed === 0 && repo.open > 0)]
    .sort((a, b) => b.merged - a.merged || b.open - a.open || a.nameWithOwner.localeCompare(b.nameWithOwner))
    .slice(0, config.limits.upstreamAlso);
  return {
    totals: { merged: mergedSearch.total, reviewed: reviewedTotal },
    featured,
    also,
  };
}

async function buildProjects() {
  const factorioRepos = new Set(config.factorioMods.map((mod) => mod.repo.toLowerCase()));
  const ranked = ownedRepos
    .filter((repo) => !repo.isFork && !repo.isArchived && repo.visibility === "PUBLIC"
      && repo.nameWithOwner.toLowerCase() !== `${login}/${login}`.toLowerCase()
      && !factorioRepos.has(repo.nameWithOwner.toLowerCase()))
    .map((repo) => ({ repo, score: contributionScore(repoContributions.get(repo.nameWithOwner)) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.repo.name.localeCompare(b.repo.name))
    .slice(0, config.limits.projects);
  if (!ranked.length) return [];

  const fields = ranked.map(({ repo }, index) => `p${index}: repository(owner: ${JSON.stringify(login)}, name: ${JSON.stringify(repo.name)}) {
    defaultBranchRef { target { ... on Commit { history { totalCount } } } }
  }`).join("\n");
  const commits = await graphql(`query ProjectCommits { ${fields} }`, {});
  return ranked.map(({ repo, score }, index) => {
    const curated = config.projects[repo.nameWithOwner] ?? {};
    const release = repo.latestRelease && /^v?\d/.test(repo.latestRelease.tagName) ? repo.latestRelease : null;
    const color = barPalette[curated.color] ? curated.color : "purple";
    return {
      nameWithOwner: repo.nameWithOwner,
      name: repo.name,
      url: repo.url,
      emoji: curated.emoji ?? "📦",
      color,
      about: curated.about ?? repo.description ?? "",
      commits: commits[`p${index}`]?.defaultBranchRef?.target?.history?.totalCount ?? 0,
      contributionsPastYear: score,
      release: release && { tagName: release.tagName, url: release.url },
      homepage: normalizeUrl(repo.homepageUrl),
    };
  });
}

async function buildFactorio(previous) {
  const previousMods = new Map((previous?.mods ?? []).map((mod) => [mod.id, mod]));
  const mods = [];
  for (const mod of config.factorioMods) {
    try {
      const response = await fetch(`https://mods.factorio.com/api/mods/${encodeURIComponent(mod.id)}`, {
        headers: { "user-agent": "jatmn-profile-metrics" },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const portal = await response.json();
      const latest = [...(portal.releases ?? [])].sort((a, b) => String(a.released_at).localeCompare(String(b.released_at))).at(-1);
      mods.push({
        id: mod.id,
        group: mod.group,
        repo: mod.repo,
        title: mod.title ?? portal.title ?? mod.id,
        about: mod.about ?? portal.summary ?? "",
        owner: portal.owner ?? null,
        downloads: portal.downloads_count ?? 0,
        version: latest?.version ?? null,
      });
    } catch (error) {
      const fallback = previousMods.get(mod.id);
      if (!fallback) {
        console.warn(`Factorio mod ${mod.id} is unavailable (${error.message}); leaving it out.`);
        continue;
      }
      console.warn(`Factorio mod ${mod.id} is unavailable (${error.message}); keeping the previous counts.`);
      mods.push({ ...fallback, group: mod.group, repo: mod.repo });
    }
  }
  mods.sort((a, b) => b.downloads - a.downloads || a.title.localeCompare(b.title));
  return { mods };
}

function buildFocusAreas() {
  const factorioRepos = new Set(config.factorioMods.map((mod) => mod.repo.toLowerCase()));
  const areas = config.focusAreas.map((area) => ({ ...area, total: 0, members: [] }));
  const other = { key: "other", label: "Other", total: 0, members: [] };
  let total = 0;
  for (const repo of repoContributions.values()) {
    const name = repo.nameWithOwner;
    if (blockedOwners.has(repo.owner.toLowerCase())) continue;
    if (name.toLowerCase() === `${login}/${login}`.toLowerCase()) continue;
    const score = contributionScore(repo);
    const area = areas.find((candidate) => matchesArea(candidate, repo, factorioRepos)) ?? other;
    area.total += score;
    area.members.push({ name: name.split("/")[1], score });
    total += score;
  }
  return [...areas, other]
    .filter((area) => area.total > 0 && (area.key !== "other" || (area.total / total) * 100 >= 0.5))
    .map((area) => ({
      key: area.key,
      colorIndex: area.key === "other" ? 5 : config.focusAreas.findIndex((candidate) => candidate.key === area.key) % 5,
      label: area.label,
      percent: Math.round((area.total / total) * 1000) / 10,
      contributions: area.total,
      note: area.note ?? area.members
        .filter((member) => member.score >= area.total / 100)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map((member) => member.name)
        .join(" · "),
    }))
    .sort((a, b) => (a.key === "other") - (b.key === "other") || b.contributions - a.contributions);
}

function matchesArea(area, repo, factorioRepos) {
  const name = repo.nameWithOwner.toLowerCase();
  return (area.owners ?? []).some((owner) => owner.toLowerCase() === repo.owner.toLowerCase())
    || (area.repos ?? []).some((candidate) => candidate.toLowerCase() === name)
    || (area.factorio && factorioRepos.has(name))
    || (area.pattern && new RegExp(area.pattern, "i").test(name.split("/")[1]));
}

async function readPreviousMetrics() {
  try {
    return JSON.parse(await readFile(metricsFile, "utf8"));
  } catch {
    return null;
  }
}

function contributionScore(repo) {
  return repo ? repo.commits + repo.pullRequests + repo.reviews + repo.issues : 0;
}

function isPublic(repo) {
  return Boolean(repo) && !repo.isPrivate && (repo.visibility === undefined || repo.visibility === "PUBLIC");
}

// Upstream lists skip my own repositories and blocked owners.
function isExcluded(nameWithOwner) {
  const owner = nameWithOwner.split("/")[0].toLowerCase();
  return owner === login.toLowerCase() || blockedOwners.has(owner);
}

// ---------- README ----------

function renderReadme(template, data, barFiles) {
  const blocks = {
    upstream: renderUpstreamMarkdown(data.upstream, barFiles),
    projects: renderProjectsMarkdown(data.projects, barFiles),
    factorio: renderFactorioMarkdown(data.factorio, barFiles),
    activity: `<sub>Updated ${formatDate(data.updatedAt)} · totals may include private activity; only public repositories are named.</sub>`,
  };
  return Object.entries(blocks).reduce((readme, [name, content]) => {
    const pattern = new RegExp(`(<!-- profile:${name}:start -->)[\\s\\S]*?(<!-- profile:${name}:end -->)`);
    if (!pattern.test(readme)) {
      throw new Error(`README.md is missing the <!-- profile:${name}:start --> / <!-- profile:${name}:end --> markers.`);
    }
    return readme.replace(pattern, (_, start, end) => `${start}\n${content}\n${end}`);
  }, template);
}

function renderUpstreamMarkdown(upstreamData, barFiles) {
  const maxTotal = Math.max(1, ...upstreamData.featured.map((repo) => repo.merged + repo.reviewed));
  const rows = upstreamData.featured.map((repo) => {
    const merged = repo.merged ? `[${formatNumber(repo.merged)} merged ↗](${mergedUrl(repo.nameWithOwner)})` : "—";
    const reviewed = repo.reviewed ? `[${formatNumber(repo.reviewed)} reviewed ↗](${reviewedUrl(repo.nameWithOwner)})` : "—";
    const detail = [repo.role, repo.focus].filter(Boolean).map(md).join(" · ");
    const [aBlocks, rBlocks] = dualLedCounts(repo.merged, repo.reviewed, maxTotal);
    const meter = dualLedImg(barFiles, aBlocks, rBlocks, `${formatNumber(repo.merged)} authored, ${formatNumber(repo.reviewed)} reviewed`);
    return `| [\`${repo.nameWithOwner}\`](${repo.url})<br><sub>${detail}</sub> | ${meter} | ${merged} | ${reviewed} |`;
  });
  const also = upstreamData.also.map((repo) => repo.merged
    ? `[${md(repo.nameWithOwner)}](${mergedUrl(repo.nameWithOwner)}) (${formatNumber(repo.merged)} merged)`
    : `[${md(repo.nameWithOwner)}](${authoredUrl(repo.nameWithOwner)}) (${formatNumber(repo.open)} open PR${repo.open === 1 ? "" : "s"})`);
  also.push(`[all merged PRs →](${searchUrl(`is:pr is:merged author:${login} ${searchScope}`)})`);
  return [
    "| Repository | Mix | Authored | Reviews |",
    "| :--- | :---: | ---: | ---: |",
    ...(rows.length ? rows : ["| No public contributions to show yet. | — | — | — |"]),
    "",
    `<sub>Mix: blue = authored, green = reviewed${also.length > 1 ? " · Also: " : " · "}${also.join(" · ")}</sub>`,
  ].join("\n");
}

function renderProjectsMarkdown(projectList, barFiles) {
  const maxCommits = Math.max(1, ...projectList.map((project) => project.commits));
  const rows = projectList.map((project) => {
    const latest = project.release
      ? `[${md(project.release.tagName)}](${project.release.url})`
      : project.homepage ? `[site ↗](${project.homepage})` : "—";
    const filled = ledCount(project.commits, maxCommits);
    const meter = singleLedImg(barFiles, project.color ?? "purple", filled, `${formatNumber(project.commits)} commits`);
    return `| ${project.emoji} [\`${project.name}\`](${project.url})<br><sub>${md(project.about)}</sub> | ${meter} | ${formatNumber(project.commits)} | ${latest} |`;
  });
  return [
    "| Repository | Activity | Commits | Latest |",
    "| :--- | :---: | ---: | ---: |",
    ...(rows.length ? rows : ["| No public projects to show yet. | — | — | — |"]),
  ].join("\n");
}

function renderFactorioMarkdown(factorioData, barFiles) {
  const own = factorioData.mods.filter((mod) => mod.group === "own");
  const yuoki = factorioData.mods.filter((mod) => mod.group === "yuoki");
  const yuokiDownloads = yuoki.reduce((sum, mod) => sum + mod.downloads, 0);
  const yuokiOwner = yuoki.find((mod) => mod.owner)?.owner ?? "YuokiTani";
  const maxOwn = Math.max(1, ...own.map((mod) => mod.downloads));
  const maxYuoki = Math.max(1, ...yuoki.map((mod) => mod.downloads));
  const row = (mod, withAbout, color, maxDl) => {
    const latest = mod.version ? `[v${md(mod.version)}](${modUrl(mod.id)}/changelog)` : "—";
    const about = withAbout && mod.about ? `<br><sub>${md(mod.about)}</sub>` : "";
    const filled = ledCount(mod.downloads, maxDl);
    const meter = singleLedImg(barFiles, color, filled, `${formatNumber(mod.downloads)} downloads`);
    return `| [**${md(mod.title)}**](${modUrl(mod.id)}) <sub>· [source](https://github.com/${mod.repo})</sub>${about} | ${meter} | ${formatNumber(mod.downloads)} | ${latest} |`;
  };
  return [
    `I maintain the **Yuoki Industries** suite by [${md(yuokiOwner)}](https://mods.factorio.com/user/${encodeURIComponent(yuokiOwner)}) for Factorio 2.1 (${formatNumber(yuokiDownloads)} downloads across ${yuoki.length} mod${yuoki.length === 1 ? "" : "s"}), and publish a few mods of my own.`,
    "",
    "| My mods | Share | Downloads | Latest |",
    "| :--- | :---: | ---: | ---: |",
    ...own.map((mod) => row(mod, true, "cyan", maxOwn)),
    "",
    "| Yuoki Industries (maintainer) | Share | Downloads | Latest |",
    "| :--- | :---: | ---: | ---: |",
    ...yuoki.map((mod) => row(mod, false, "amber", maxYuoki)),
    "",
    `<sub>Download counts from the [Factorio mod portal](https://mods.factorio.com/user/${encodeURIComponent(login)}).</sub>`,
  ].join("\n");
}

function ledCount(value, maxValue, blocks = 10) {
  if (value <= 0) return 0;
  return Math.max(1, Math.min(blocks, Math.round((value / Math.max(maxValue, 1)) * blocks)));
}

function dualLedCounts(authored, reviewed, maxTotal, blocks = 10) {
  const total = authored + reviewed;
  if (total <= 0) return [0, 0];
  const filled = Math.max(1, Math.min(blocks, Math.round((total / Math.max(maxTotal, 1)) * blocks)));
  if (authored > 0 && reviewed > 0) {
    if (filled === 1) return authored >= reviewed ? [1, 0] : [0, 1];
    const authoredBlocks = Math.max(1, Math.min(filled - 1, Math.round((authored / total) * filled)));
    return [authoredBlocks, filled - authoredBlocks];
  }
  return authored > 0 ? [filled, 0] : [0, filled];
}

function singleLedImg(barFiles, color, filled, alt, blocks = 10) {
  const safeColor = barPalette[color] ? color : "purple";
  const filename = `led-${safeColor}-${filled}.svg`;
  if (!barFiles.has(filename)) {
    const fills = Array.from({ length: blocks }, (_, i) => (i < filled ? barPalette[safeColor] : null));
    barFiles.set(filename, renderLedSvg(fills));
  }
  return `<img src="./assets/bars/${filename}" width="78" height="9" alt="${escapeXml(alt)}">`;
}

function dualLedImg(barFiles, authoredBlocks, reviewedBlocks, alt, blocks = 10) {
  const filename = `dual-${authoredBlocks}-${reviewedBlocks}.svg`;
  if (!barFiles.has(filename)) {
    const fills = Array.from({ length: blocks }, (_, i) => {
      if (i < authoredBlocks) return barPalette.blue;
      if (i < authoredBlocks + reviewedBlocks) return barPalette.green;
      return null;
    });
    barFiles.set(filename, renderLedSvg(fills));
  }
  return `<img src="./assets/bars/${filename}" width="78" height="9" alt="${escapeXml(alt)}">`;
}

function renderLedSvg(fills) {
  const width = fills.length * 8 - 2;
  const rects = fills.map((fill, index) => (fill
    ? `<rect x="${index * 8}" y="0" width="6" height="9" rx="1" fill="${fill}"/>`
    : `<rect x="${index * 8}" y="0" width="6" height="9" rx="1" fill="#808c9c" fill-opacity="0.24"/>`
  )).join("");
  return `<svg width="${width}" height="9" viewBox="0 0 ${width} 9" fill="none" xmlns="http://www.w3.org/2000/svg">${rects}</svg>\n`;
}

function mergedUrl(repo) {
  return `https://github.com/${repo}/pulls?q=${encodeURIComponent(`is:pr is:merged author:${login}`).replaceAll("%20", "+")}`;
}

function reviewedUrl(repo) {
  return `https://github.com/${repo}/pulls?q=${encodeURIComponent(`is:pr reviewed-by:${login} -author:${login}`).replaceAll("%20", "+")}`;
}

function authoredUrl(repo) {
  return `https://github.com/${repo}/pulls?q=${encodeURIComponent(`is:pr author:${login}`).replaceAll("%20", "+")}`;
}

function searchUrl(query) {
  return `https://github.com/pulls?q=${encodeURIComponent(query).replaceAll("%20", "+")}`;
}

function modUrl(id) {
  return `https://mods.factorio.com/mod/${encodeURIComponent(id)}`;
}

function md(value) {
  return escapeXml(value).replaceAll("|", "&#124;").replace(/([\\`*_[\]])/g, "\\$1");
}

// ---------- SVG ----------

function svgStyle(t) {
  return `
    text { font-family: ${sans}; }
    .mono { font-family: ${mono}; font-variant-numeric: tabular-nums; }
    .card { fill: ${t.card}; stroke: ${t.border}; }
    .tile { fill: ${t.tile}; stroke: ${t.border}; }
    .grid { stroke: ${t.border}; }
    .fg { fill: ${t.fg}; }
    .mu { fill: ${t.mu}; }
    .c1 { fill: ${t.c1}; } .c2 { fill: ${t.c2}; } .c3 { fill: ${t.c3}; } .c4 { fill: ${t.c4}; } .c5 { fill: ${t.c5}; }
    .a0 { fill: ${t.c1}; } .a1 { fill: ${t.c2}; } .a2 { fill: ${t.c4}; } .a3 { fill: ${t.c3}; } .a4 { fill: ${t.c5}; } .a5 { fill: ${t.c6}; }
    .s0 { stroke: ${t.c1}; fill: none; } .s1 { stroke: ${t.c2}; fill: none; } .s2 { stroke: ${t.c4}; fill: none; }
    .s3 { stroke: ${t.c3}; fill: none; } .s4 { stroke: ${t.c5}; fill: none; } .s5 { stroke: ${t.c6}; fill: none; }
    .delta-pos { fill: ${t.deltaBg}; }
    .delta-neg { fill: ${t.deltaNegBg}; }
    .sprint { fill: ${t.sprintBg}; }
    .area { fill: ${t.c1}; opacity: 0.14; }
    .line-daily { stroke: ${t.c1}; opacity: 0.65; fill: none; }
    .line-ma { stroke: ${t.c2}; fill: none; }
  `;
}

function svgDocument(width, height, title, desc, mode, body) {
  const t = themes[mode];
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">${escapeXml(title)}</title>
  <desc id="desc">${escapeXml(desc)}</desc>
  <style>${svgStyle(t)}
  </style>
${body}
</svg>
`;
}

function computeDeltas(data) {
  const days = data.contributionTrends.last60Days;
  if (days.length < 60) return { commitDelta: null, prDelta: null };
  const prev30 = days.slice(0, 30);
  const prevCommits = prev30.reduce((sum, day) => sum + day.commits, 0);
  const prevPrs = prev30.reduce((sum, day) => sum + day.pullRequests, 0);
  const lastCommits = data.contributionWindows.last30Days.totalCommitContributions;
  const lastPrs = data.contributionWindows.last30Days.totalPullRequestContributions;
  return {
    commitDelta: prevCommits > 0 ? Math.round(((lastCommits - prevCommits) / prevCommits) * 100) : null,
    prDelta: prevPrs > 0 ? Math.round(((lastPrs - prevPrs) / prevPrs) * 100) : null,
  };
}

function renderHeaderSvg(data, mode) {
  const t = themes[mode];
  const width = 840;
  const height = 176;
  const { header } = config;
  const { merged, reviewed } = data.upstream.totals;
  const c30 = data.contributionWindows.last30Days;
  const c = data.contributions;
  const { commitDelta } = computeDeltas(data);
  const totalModDownloads = data.factorio.mods.reduce((sum, mod) => sum + mod.downloads, 0);
  const modCount = data.factorio.mods.length;

  const pillText = merged > 0 && reviewed > 0
    ? `${(reviewed / merged).toFixed(1)}× REVIEW-TO-PR RATIO`
    : `${header.location} · ${header.website}`.toUpperCase();
  const pillWidth = Math.max(180, Math.min(280, pillText.length * 6.8 + 44));
  const highlights = (header.highlights ?? header.tags ?? []).join(" · ");

  const commitSub = commitDelta !== null
    ? `<rect class="${commitDelta >= 0 ? "delta-pos" : "delta-neg"}" x="104" y="112" width="54" height="19" rx="9.5"/>
      <text class="mono ${commitDelta >= 0 ? "c3" : "mu"}" x="131" y="125" font-size="10" font-weight="700" text-anchor="middle">${commitDelta >= 0 ? "+" : ""}${commitDelta}%</text>`
    : `<text class="mono mu" x="158" y="128" font-size="10.5" text-anchor="end">${formatCompactNumber(c.totalCommitContributions)}/yr</text>`;

  return svgDocument(
    width,
    height,
    `${header.name} — ${header.title}`,
    `${header.name}, ${header.title}. ${formatNumber(merged)} merged upstream pull requests, ${formatNumber(reviewed)} pull requests reviewed, ${formatNumber(c30.totalCommitContributions)} commits in the last 30 days, and ${formatNumber(totalModDownloads)} Factorio mod downloads across ${modCount} mods.`,
    mode,
    `  <defs>
    <radialGradient id="hdrGlow" cx="12%" cy="14%" r="65%">
      <stop offset="0%" stop-color="${t.c1}" stop-opacity="0.15"/>
      <stop offset="100%" stop-color="${t.c1}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect class="card" x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="10"/>
  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" rx="10" fill="url(#hdrGlow)"/>
  <rect class="tile" x="26" y="20" width="${round(pillWidth)}" height="22" rx="11"/>
  <circle class="c3" cx="39" cy="31" r="3.5"/>
  <text class="mono mu" x="50" y="34.5" font-size="10">${escapeXml(pillText)}</text>
  <text class="fg" x="26" y="90" font-size="45" font-weight="700" letter-spacing="-1.2">${escapeXml(header.name)}</text>
  <text class="mu" x="26" y="116" font-size="14.5">${escapeXml(truncate(header.title, 60))}</text>
  <text class="mono mu" x="26" y="148" font-size="11">${escapeXml(truncate(highlights, 64))}</text>
  <g transform="translate(466 15)">
    <rect class="tile" x="0" y="0" width="172" height="68" rx="8"/>
    <text class="mu" x="14" y="21" font-size="10.5">Upstream merged</text>
    <text class="mono fg" x="14" y="52" font-size="25" font-weight="700">${formatNumber(merged)}</text>
    <text class="mono c1" x="158" y="50" font-size="10.5" text-anchor="end">PRs ↗</text>
    <rect class="tile" x="182" y="0" width="172" height="68" rx="8"/>
    <text class="mu" x="196" y="21" font-size="10.5">PRs reviewed</text>
    <text class="mono fg" x="196" y="52" font-size="25" font-weight="700">${formatNumber(reviewed)}</text>
    <text class="mono c3" x="340" y="50" font-size="10.5" text-anchor="end">public</text>
    <rect class="tile" x="0" y="78" width="172" height="68" rx="8"/>
    <text class="mu" x="14" y="99" font-size="10.5">Commits · 30d</text>
    <text class="mono fg" x="14" y="130" font-size="22" font-weight="700">${formatNumber(c30.totalCommitContributions)}</text>
    ${commitSub}
    <rect class="tile" x="182" y="78" width="172" height="68" rx="8"/>
    <text class="mu" x="196" y="99" font-size="10.5">Factorio mods</text>
    <text class="mono fg" x="196" y="130" font-size="22" font-weight="700">${formatCompactNumber(totalModDownloads)}</text>
    <text class="mono c2" x="342" y="128" font-size="10.5" text-anchor="end">${modCount} mod${modCount === 1 ? "" : "s"}</text>
  </g>`,
  );
}

function renderMetricsSvg(data, mode) {
  const width = 840;
  const height = 180;
  const areas = data.focusAreas.slice(0, 5);
  const totalFocus = data.focusAreas.reduce((sum, area) => sum + area.contributions, 0);
  const cx = 76;
  const cy = 94;
  const radius = 50;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const donutSegs = areas.length
    ? areas.map((area) => {
        const len = (area.percent / 100) * circ;
        const dash = `${round(Math.max(len - 2.5, 1))} ${round(circ)}`;
        const seg = `<circle class="s${area.colorIndex}" cx="${cx}" cy="${cy}" r="${radius}" stroke-width="13.5" stroke-dasharray="${dash}" stroke-dashoffset="${round(-offset)}" transform="rotate(-90 ${cx} ${cy})"/>`;
        offset += len;
        return seg;
      }).join("")
    : `<circle class="grid" cx="${cx}" cy="${cy}" r="${radius}" stroke-width="13.5" fill="none"/>`;

  const focusList = areas.map((area, index) => `  <g transform="translate(150 ${44 + index * 24})">
    <circle class="a${area.colorIndex}" cx="5" cy="-4" r="4"/>
    <text class="fg" x="16" y="0" font-size="11.5" font-weight="600">${escapeXml(truncate(area.label, 28))}</text>
    <text class="mono mu" x="228" y="0" font-size="11" text-anchor="end">${Math.round(area.percent)}%</text>
  </g>`).join("\n");

  const days = data.contributionTrends.last60Days;
  const c = data.contributions;
  const c30 = data.contributionWindows.last30Days;
  const { prDelta } = computeDeltas(data);
  const stacked = days.map((day) => day.commits + day.pullRequests + day.reviews);
  const maxStacked = Math.max(...stacked, 1);
  const midStacked = Math.round(maxStacked / 2);
  const ma7 = stacked.map((_, index) => {
    const slice = stacked.slice(Math.max(0, index - 6), index + 1);
    return slice.reduce((sum, value) => sum + value, 0) / slice.length;
  });

  const box = { x: 440, y: 80, w: 376, h: 72 };
  const stepX = box.w / Math.max(days.length - 1, 1);
  const peakIdx = stacked.length ? stacked.indexOf(maxStacked) : -1;
  const peakDay = peakIdx >= 0 ? days[peakIdx] : null;
  const peakX = peakIdx >= 0 ? round(box.x + peakIdx * stepX) : box.x;

  // Highlight peak 7-day sprint window when activity surges >= 1.6x overall mean.
  let sprintBand = "";
  if (days.length >= 14) {
    const mean = stacked.reduce((sum, value) => sum + value, 0) / stacked.length;
    const peakMa = Math.max(...ma7);
    const peakMaEnd = ma7.indexOf(peakMa);
    if (mean > 0 && peakMa >= mean * 1.6 && peakMaEnd >= 6) {
      const startIdx = Math.max(0, peakMaEnd - 7);
      const sx = round(box.x + startIdx * stepX);
      const sw = round(Math.min(7, days.length - 1 - startIdx) * stepX);
      sprintBand = `<rect class="sprint" x="${sx}" y="${box.y - 2}" width="${sw}" height="${box.h + 2}" rx="3"/>`;
    }
  }

  const areaD = days.length >= 2 ? areaPath(stacked, maxStacked, box) : "";
  const lineD = days.length >= 2 ? linePath(stacked, maxStacked, box) : "";
  const maD = days.length >= 2 ? linePath(ma7, maxStacked, box) : "";
  const peakAnchor = peakIdx > days.length * 0.45 ? "end" : "start";
  const peakLabelX = peakAnchor === "end" ? peakX - 8 : peakX + 8;
  const peakAnnotation = peakDay
    ? `<circle class="c2" cx="${peakX}" cy="${box.y}" r="3"/>
  <text class="mono c2" x="${round(peakLabelX)}" y="${box.y - 6}" font-size="9" font-weight="700" text-anchor="${peakAnchor}">${escapeXml(formatShortDate(peakDay.date).toUpperCase())} · ${formatNumber(maxStacked)}</text>`
    : "";

  const first = days[0]?.date;
  const middle = days[Math.floor((days.length - 1) / 2)]?.date;
  const last = days.at(-1)?.date;
  const topRightMeta = prDelta !== null
    ? `PRs ${prDelta >= 0 ? "+" : ""}${prDelta}% vs prior 30d`
    : `${formatNumber(c.totalCommitContributions)} commits this year`;

  return svgDocument(
    width,
    height,
    "Focus and Velocity",
    `Where my time goes over the past 12 months (${formatNumber(totalFocus)} public contributions): ${areas.map((a) => `${a.label} ${Math.round(a.percent)}%`).join(", ")}. Last 30 days: ${formatNumber(c30.totalCommitContributions)} commits, ${formatNumber(c30.totalPullRequestContributions)} pull requests, and ${formatNumber(c30.totalPullRequestReviewContributions)} distinct PRs reviewed.`,
    mode,
    `  <rect class="card" x=".5" y=".5" width="394" height="179" rx="10"/>
  <text class="fg" x="20" y="25" font-size="12.5" font-weight="700">Where my time goes · 12m</text>
  ${donutSegs}
  <text class="mono fg" x="${cx}" y="${cy - 1}" font-size="15.5" font-weight="700" text-anchor="middle">${formatNumber(totalFocus)}</text>
  <text class="mu" x="${cx}" y="${cy + 13}" font-size="9.5" text-anchor="middle">public pts</text>
${focusList}
  <rect class="card" x="406.5" y=".5" width="433" height="179" rx="10"/>
  <text class="fg" x="424" y="25" font-size="12.5" font-weight="700">Velocity · 60 days</text>
  <text class="mono mu" x="820" y="25" font-size="10.5" text-anchor="end">${escapeXml(topRightMeta)}</text>
  <text x="424" y="51"><tspan class="mono c1" font-size="14.5" font-weight="700">${formatNumber(c30.totalCommitContributions)}</tspan><tspan class="mu" font-size="10.5" dx="5">commits</tspan><tspan class="mono c2" font-size="14.5" font-weight="700" dx="18">${formatNumber(c30.totalPullRequestContributions)}</tspan><tspan class="mu" font-size="10.5" dx="5">PRs</tspan><tspan class="mono c3" font-size="14.5" font-weight="700" dx="18">${formatNumber(c30.totalPullRequestReviewContributions)}</tspan><tspan class="mu" font-size="10.5" dx="5">reviews</tspan></text>
  <line class="grid" x1="${box.x}" y1="${box.y}" x2="${box.x + box.w}" y2="${box.y}" stroke-dasharray="2 3"/>
  <line class="grid" x1="${box.x}" y1="${round(box.y + box.h / 2)}" x2="${box.x + box.w}" y2="${round(box.y + box.h / 2)}" stroke-dasharray="2 3"/>
  <text class="mono mu" x="${box.x - 5}" y="${box.y + 3}" font-size="8.5" text-anchor="end">${formatNumber(maxStacked)}</text>
  <text class="mono mu" x="${box.x - 5}" y="${round(box.y + box.h / 2 + 3)}" font-size="8.5" text-anchor="end">${formatNumber(midStacked)}</text>
  ${sprintBand}
  ${areaD ? `<path class="area" d="${areaD}"/>` : ""}
  ${lineD ? `<path class="line-daily" d="${lineD}" stroke-width="1.5" stroke-linejoin="round"/>` : ""}
  ${maD ? `<path class="line-ma" d="${maD}" stroke-width="2" stroke-linejoin="round"/>` : ""}
  ${peakAnnotation}
  ${first ? `<text class="mono mu" x="${box.x}" y="168" font-size="9.5">${formatShortDate(first)}</text><text class="mono mu" x="${round(box.x + box.w / 2)}" y="168" font-size="9.5" text-anchor="middle">${formatShortDate(middle)}</text><text class="mono mu" x="${box.x + box.w}" y="168" font-size="9.5" text-anchor="end">${formatShortDate(last)}</text>` : ""}`,
  );
}

function linePath(values, maxVal, { x, y, w, h }) {
  const step = w / Math.max(values.length - 1, 1);
  return values
    .map((value, index) => `${index === 0 ? "M" : "L"}${round(x + index * step)} ${round(y + h - (value / maxVal) * h)}`)
    .join(" ");
}

function areaPath(values, maxVal, box) {
  return `${linePath(values, maxVal, box)} L${round(box.x + box.w)} ${round(box.y + box.h)} L${round(box.x)} ${round(box.y + box.h)} Z`;
}

// ---------- helpers ----------

function extractDailyContributions(calendar, count) {
  const days = calendar.weeks
    .flatMap((week) => week.contributionDays)
    .map((day) => ({
      date: day.date,
      count: day.contributionCount,
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return days.slice(-count);
}

function normalizeUrl(value) {
  if (!value) return null;
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

function truncate(value, max) {
  const text = String(value ?? "").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function daysAgo(days) {
  const date = new Date(now);
  date.setUTCDate(date.getUTCDate() - days);
  return date;
}

function startOfUtcDay(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
}

function formatNumber(value) {
  return new Intl.NumberFormat("en-US").format(value);
}

function formatCompactNumber(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return formatNumber(value);
}

function formatDate(value) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Los_Angeles",
  }).format(new Date(value));
}

function formatShortDate(value) {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
