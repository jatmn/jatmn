import { mkdir, readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import * as config from "./profile-config.mjs";

const login = process.env.GITHUB_LOGIN || "jatmn";
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const rootDir = new URL("../", import.meta.url);
const outDir = new URL("assets/", rootDir);
const readmeFile = new URL("README.md", rootDir);
const metricsFile = new URL("profile-metrics.json", outDir);
const now = new Date();
const from60 = startOfUtcDay(daysAgo(59));
const from30 = startOfUtcDay(daysAgo(29));
const to = now.toISOString();
const blockedOwners = new Set(config.excludedOwners.map((owner) => owner.toLowerCase()));
const searchScope = `is:public ${[login, ...config.excludedOwners].map((owner) => `-user:${owner}`).join(" ")}`;

const sans = "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif";
const areaColors = [
  ["#0969da", "#4493f8"],
  ["#8250df", "#ab7df8"],
  ["#bf8700", "#d29922"],
  ["#1a7f37", "#3fb950"],
  ["#59636e", "#9198a1"],
  ["#afb8c1", "#656c76"],
];
// Primer colors; each image follows the viewer's light or dark color scheme.
const themeCss = `
    text { font-family: ${sans}; }
    .card { fill: #f6f8fa; stroke: #d1d9e0; }
    .edge { stroke: #d1d9e0; }
    .fg { fill: #1f2328; }
    .mu { fill: #59636e; }
    .fa { fill: #818b98; }
    .ac { fill: #0969da; } .pu { fill: #8250df; } .gr { fill: #1a7f37; }
    .acs { stroke: #0969da; } .pus { stroke: #8250df; } .grs { stroke: #1a7f37; }
    ${areaColors.map(([light], index) => `.a${index} { fill: ${light}; }`).join(" ")}
    @media (prefers-color-scheme: dark) {
      .card { fill: #151b23; stroke: #3d444d; }
      .edge { stroke: #3d444d; }
      .fg { fill: #f0f6fc; }
      .mu { fill: #9198a1; }
      .fa { fill: #656c76; }
      .ac { fill: #4493f8; } .pu { fill: #ab7df8; } .gr { fill: #3fb950; }
      .acs { stroke: #4493f8; } .pus { stroke: #ab7df8; } .grs { stroke: #3fb950; }
      ${areaColors.map(([, dark], index) => `.a${index} { fill: ${dark}; }`).join(" ")}
    }`;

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
const outputs = [
  [metricsFile, `${JSON.stringify(metrics, null, 2)}\n`],
  [new URL("profile-header.svg", outDir), renderHeaderSvg(metrics)],
  [new URL("profile-focus.svg", outDir), renderFocusSvg(metrics)],
  [new URL("profile-metrics.svg", outDir), renderActivitySvg(metrics)],
  [readmeFile, renderReadme(await readFile(readmeFile, "utf8"), metrics)],
];
await mkdir(outDir, { recursive: true });
for (const [file, content] of outputs) {
  await writeFile(file, content);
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
    return {
      nameWithOwner: repo.nameWithOwner,
      name: repo.name,
      url: repo.url,
      emoji: curated.emoji ?? "📦",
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

function renderReadme(template, data) {
  const blocks = {
    upstream: renderUpstreamMarkdown(data.upstream),
    projects: renderProjectsMarkdown(data.projects),
    factorio: renderFactorioMarkdown(data.factorio),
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

function renderUpstreamMarkdown(upstreamData) {
  const rows = upstreamData.featured.map((repo) => {
    const merged = repo.merged ? `[${formatNumber(repo.merged)} merged ↗](${mergedUrl(repo.nameWithOwner)})` : "—";
    const reviewed = repo.reviewed ? `[${formatNumber(repo.reviewed)} reviewed ↗](${reviewedUrl(repo.nameWithOwner)})` : "—";
    const detail = [repo.role, repo.focus].filter(Boolean).map(md).join(" · ");
    return `| [\`${repo.nameWithOwner}\`](${repo.url})<br><sub>${detail}</sub> | ${merged} | ${reviewed} |`;
  });
  const also = upstreamData.also.map((repo) => repo.merged
    ? `[${md(repo.nameWithOwner)}](${mergedUrl(repo.nameWithOwner)}) (${formatNumber(repo.merged)} merged)`
    : `[${md(repo.nameWithOwner)}](${authoredUrl(repo.nameWithOwner)}) (${formatNumber(repo.open)} open PR${repo.open === 1 ? "" : "s"})`);
  also.push(`[all merged PRs →](${searchUrl(`is:pr is:merged author:${login} ${searchScope}`)})`);
  return [
    "| Repository | Authored | Reviews |",
    "| :--- | ---: | ---: |",
    ...(rows.length ? rows : ["| No public contributions to show yet. | — | — |"]),
    "",
    `<sub>${also.length > 1 ? "Also: " : ""}${also.join(" · ")}</sub>`,
  ].join("\n");
}

function renderProjectsMarkdown(projectList) {
  const rows = projectList.map((project) => {
    const latest = project.release
      ? `[${md(project.release.tagName)}](${project.release.url})`
      : project.homepage ? `[site ↗](${project.homepage})` : "—";
    return `| ${project.emoji} [\`${project.name}\`](${project.url})<br><sub>${md(project.about)}</sub> | ${formatNumber(project.commits)} commits | ${latest} |`;
  });
  return [
    "| Repository | Activity | Latest |",
    "| :--- | ---: | ---: |",
    ...(rows.length ? rows : ["| No public projects to show yet. | — | — |"]),
  ].join("\n");
}

function renderFactorioMarkdown(factorioData) {
  const own = factorioData.mods.filter((mod) => mod.group === "own");
  const yuoki = factorioData.mods.filter((mod) => mod.group === "yuoki");
  const yuokiDownloads = yuoki.reduce((sum, mod) => sum + mod.downloads, 0);
  const yuokiOwner = yuoki.find((mod) => mod.owner)?.owner ?? "YuokiTani";
  const row = (mod, withAbout) => {
    const latest = mod.version ? `[v${md(mod.version)}](${modUrl(mod.id)}/changelog)` : "—";
    const about = withAbout && mod.about ? `<br><sub>${md(mod.about)}</sub>` : "";
    return `| [**${md(mod.title)}**](${modUrl(mod.id)}) <sub>· [source](https://github.com/${mod.repo})</sub>${about} | ${formatNumber(mod.downloads)} | ${latest} |`;
  };
  return [
    `I maintain the **Yuoki Industries** suite by [${md(yuokiOwner)}](https://mods.factorio.com/user/${encodeURIComponent(yuokiOwner)}) for Factorio 2.1 (${formatNumber(yuokiDownloads)} downloads across ${yuoki.length} mod${yuoki.length === 1 ? "" : "s"}), and publish a few mods of my own.`,
    "",
    "| My mods | Downloads | Latest |",
    "| :--- | ---: | ---: |",
    ...own.map((mod) => row(mod, true)),
    "",
    "| Yuoki Industries (maintainer) | Downloads | Latest |",
    "| :--- | ---: | ---: |",
    ...yuoki.map((mod) => row(mod, false)),
    "",
    `<sub>Download counts from the [Factorio mod portal](https://mods.factorio.com/user/${encodeURIComponent(login)}).</sub>`,
  ].join("\n");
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

function svgDocument(width, height, title, desc, body) {
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">${escapeXml(title)}</title>
  <desc id="desc">${escapeXml(desc)}</desc>
  <style>${themeCss}
  </style>
${body}
</svg>
`;
}

function renderHeaderSvg(data) {
  const width = 840;
  const height = 200;
  const { header } = config;
  const figures = [
    [formatNumber(data.upstream.totals.merged), "merged PRs in other people's repos", 22],
    [formatNumber(data.upstream.totals.reviewed), "pull requests reviewed", 22],
    [header.location, header.website, 16],
  ];
  return svgDocument(width, height, `${header.name} — ${header.title}`,
    `${header.name}, ${header.title}. ${header.tags.join(", ")}. ${formatNumber(data.upstream.totals.merged)} merged pull requests in other people's public repositories and ${formatNumber(data.upstream.totals.reviewed)} pull requests reviewed. ${header.location}.`,
    `  <clipPath id="frame"><rect width="${width}" height="${height}" rx="8"/></clipPath>
  <rect class="card" x=".5" y=".5" width="${width - 1}" height="${height - 1}" rx="8"/>
  <rect class="ac" clip-path="url(#frame)" width="4" height="${height}"/>
  <text class="fg" x="40" y="76" font-size="46" font-weight="600" letter-spacing="-1">${escapeXml(header.name)}</text>
  <text class="fg" x="40" y="108" font-size="18" opacity=".85">${escapeXml(header.title)}</text>
  <text class="mu" x="40" y="154" font-size="11.5" letter-spacing="1.5">${escapeXml(header.tags.map((tag) => tag.toUpperCase()).join("  ·  "))}</text>
  <line class="edge" x1="560" y1="36" x2="560" y2="${height - 36}"/>
${figures.map(([value, label, size], index) => `  <text class="fg" x="588" y="${62 + index * 48}" font-size="${size}" font-weight="600">${escapeXml(value)}</text>
  <text class="mu" x="588" y="${81 + index * 48}" font-size="12.5">${escapeXml(label)}</text>`).join("\n")}`);
}

function renderFocusSvg(data) {
  const width = 840;
  const areas = data.focusAreas;
  const height = 40 + Math.max(areas.length, 1) * 32;
  let x = 0;
  const segments = areas.map((area, index) => {
    const segmentWidth = (width * area.percent) / 100;
    const last = index === areas.length - 1;
    const rect = `<rect class="a${area.colorIndex}" x="${round(x)}" y="0" width="${round(last ? width - x : Math.max(segmentWidth - 2, 0))}" height="18"/>`;
    x += segmentWidth;
    return rect;
  }).join("");
  const rows = areas.map((area, index) => `  <g transform="translate(0 ${50 + index * 32})">
    <rect class="a${area.colorIndex}" y="-10" width="12" height="12" rx="3"/>
    <text class="fg" x="22" font-size="14.5" font-weight="600">${escapeXml(area.label)}</text>
    <text class="fg" x="290" font-size="14.5" font-weight="600" text-anchor="end">${Math.round(area.percent)}%</text>
    <text class="mu" x="316" font-size="13.5">${escapeXml(truncate(area.note, 72))}</text>
  </g>`).join("\n");
  return svgDocument(width, height, "Where my time goes",
    `Share of public contributions in the past year: ${areas.map((area) => `${area.label} ${Math.round(area.percent)}%`).join(", ")}.`,
    `  <clipPath id="bar"><rect width="${width}" height="18" rx="5"/></clipPath>
  <g clip-path="url(#bar)">${segments}</g>
${rows}`);
}

function renderActivitySvg(data) {
  const width = 840;
  const height = 360;
  const days = data.contributionTrends.last60Days;
  const c = data.contributions;
  const c30 = data.contributionWindows.last30Days;
  const series = [
    ["Commits", "commits", "ac", c30.totalCommitContributions, c.totalCommitContributions],
    ["Pull requests", "pullRequests", "pu", c30.totalPullRequestContributions, c.totalPullRequestContributions],
    ["Reviews", "reviews", "gr", c30.totalPullRequestReviewContributions, c.totalPullRequestReviewContributions],
  ];
  const first = days[0]?.date;
  const middle = days[Math.floor((days.length - 1) / 2)]?.date;
  const last = days.at(-1)?.date;
  const cards = series.map(([label, key, cls, recent, yearly], index) => `  <g transform="translate(${index * 284} 0)">
    <rect class="card" x=".5" y=".5" width="271" height="149" rx="6"/>
    <text class="mu" x="18" y="28" font-size="12">${label} · last 30 days</text>
    <text class="fg" x="18" y="62" font-size="28" font-weight="600">${formatNumber(recent)}</text>
    <text class="mu" x="253" y="62" font-size="12" text-anchor="end">${formatNumber(yearly)} this year</text>
    ${sparkline(days.map((day) => day[key]), { x: 18, y: 82, width: 235, height: 44, cls })}
    ${first ? `<text class="fa" x="18" y="141" font-size="10">${formatShortDate(first)}</text><text class="fa" x="253" y="141" font-size="10" text-anchor="end">${formatShortDate(last)}</text>` : ""}
  </g>`).join("\n");
  const legend = series.map(([label, , cls], index) => `<rect class="${cls}" x="${470 + index * 110}" y="185" width="10" height="10" rx="2"/><text class="mu" x="${486 + index * 110}" y="194" font-size="12">${label}</text>`).join("");
  return svgDocument(width, height, "Activity",
    `Last 30 days: ${formatNumber(c30.totalCommitContributions)} commits, ${formatNumber(c30.totalPullRequestContributions)} pull requests opened, and ${formatNumber(c30.totalPullRequestReviewContributions)} distinct PRs reviewed, with past-year totals. Sparklines and a stacked bar chart show daily commits, pull requests, and reviews over the last 60 days. Reviews count distinct PRs per window.`,
    `${cards}
  <rect class="card" x=".5" y="164.5" width="${width - 1}" height="${height - 165}" rx="6"/>
  <text class="fg" x="20" y="194" font-size="14" font-weight="600">Daily contributions · last 60 days</text>
  ${legend}
  ${stackedBars(days, series, { x: 20, y: 212, width: width - 40, height: 110 })}
  <line class="edge" x1="20" y1="322.5" x2="${width - 20}" y2="322.5"/>
  ${first ? `<text class="mu" x="20" y="342" font-size="11">${formatShortDate(first)}</text><text class="mu" x="${width / 2}" y="342" font-size="11" text-anchor="middle">${formatShortDate(middle)}</text><text class="mu" x="${width - 20}" y="342" font-size="11" text-anchor="end">${formatShortDate(last)}</text>` : ""}`);
}

function sparkline(values, { x, y, width, height, cls }) {
  if (!values.length) return "";
  const max = Math.max(...values, 1);
  const step = width / Math.max(values.length - 1, 1);
  const points = values.map((value, index) => `${round(x + index * step)} ${round(y + height - (value / max) * height)}`);
  const line = `M${points.join("L")}`;
  return `<path class="${cls}" opacity=".14" d="${line}L${x + width} ${y + height}L${x} ${y + height}Z"/><path class="${cls}s" d="${line}" fill="none" stroke-width="1.6" stroke-linejoin="round"/>`;
}

function stackedBars(days, series, { x, y, width, height }) {
  if (!days.length) return "";
  const max = Math.max(1, ...days.map((day) => series.reduce((sum, [, key]) => sum + day[key], 0)));
  const gap = 1.5;
  const barWidth = (width - gap * (days.length - 1)) / days.length;
  return days.map((day, index) => {
    let top = y + height;
    return series.map(([, key, cls]) => {
      const barHeight = (day[key] / max) * height;
      top -= barHeight;
      return barHeight > 0
        ? `<rect class="${cls}" x="${round(x + index * (barWidth + gap))}" y="${round(top)}" width="${round(barWidth)}" height="${round(barHeight)}"/>`
        : "";
    }).join("");
  }).join("");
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
