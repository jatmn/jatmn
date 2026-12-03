// Curated text for the profile. Counts, rankings, downloads, and charts are fetched live
// by update-profile-metrics.mjs; this file only labels and groups what it finds.

export const header = {
  name: "JATMN",
  title: "Hardware, software, common sense · Twigpine maintainer",
  highlights: ["openclaude", "zero", "node", "jModGuard", "Deneb", "jatmn.dev"],
  tags: ["Coding agents", "Discord tooling", "3D printing", "Factorio mods"],
  location: "Southern California",
  website: "jatmn.dev",
};

// Owners whose repositories are never featured or counted.
export const excludedOwners = ["techbreww", "joeltelling"];

// Roles and focus lines for repositories owned by others. Unlisted repositories use
// "Contributor" and their GitHub description.
export const upstream = {
  "Twigpine/openclaude": { role: "Maintainer", focus: "Provider shims, background sessions, context management, MCP" },
  "Twigpine/node": { role: "Maintainer", focus: "Security and dependency fixes, issue-ID hardening, scoped CI" },
  "Twigpine/zero": { role: "Maintainer", focus: "Durable memory tool, web search and fetch backends, TUI speed" },
  "CapSoftware/Cap": { focus: "Linux HiDPI overlays, GIF output, GPUI compositing" },
  "pnpm/pnpm": { focus: "Windows shims, workspace install speed, registry caching" },
  "Twigpine/openrecall": { focus: "Keeping service keys out of CLI output, code-scanning fixes" },
};

// Descriptions and meter accent colors for personal projects. Unlisted repositories use
// "purple" and their GitHub description.
export const projects = {
  "jatmn/jModGuard": { emoji: "🛡️", color: "purple", about: "Discord moderation bot with tunable automod and a multi-server WebUI, deployed on Bunny.net." },
  "jatmn/Deneb": { emoji: "🖨️", color: "amber", about: "Community firmware mod for the UltiMaker 2+ Connect: local-first, faster, safety-preserving." },
  "jatmn/MagicKites": { emoji: "🪁", color: "slate" },
  "jatmn/JiStats": { emoji: "📊", color: "blue" },
  "jatmn/Codex-warp": { emoji: "🔀", color: "blue", about: "Tiny proxy that lets Codex CLI talk to OpenAI-compatible providers." },
  "jatmn/neon-convoy": { emoji: "🕹️", color: "green", about: "Synthwave browser rescue puzzle game with AI drones, destructible terrain, and ten campaign sectors." },
};

// Factorio mod portal names. "own" mods are mine; "yuoki" mods are the Yuoki Industries
// suite I maintain. Their repositories are listed here instead of under My projects.
export const factorioMods = [
  { id: "jatz-distribution", group: "own", repo: "jatmn/jatz-distribution", about: "Armored freight trucks and depots that supply your factory by road." },
  { id: "basic-robots-f2", group: "own", title: "Basic Robots", repo: "jatmn/basic-robots-factorio", about: "Basic construction and logistics robots for the early game." },
  { id: "Aquilo-Make-Bots-Great-Again", group: "own", title: "Aquilo: Make Bots Great Again", repo: "jatmn/Aquilo-Make-Bots-Great-Again", about: "Restores normal robot energy usage on Aquilo." },
  { id: "InsertersDontNeedPower2_x", group: "own", repo: "jatmn/InsertersDontNeedPower-Factorio-2.x", about: "Factorio 2.1 port: inserters of all kinds run without power." },
  { id: "yuoki-quinityn", group: "own", repo: "jatmn/yuoki-quinityn", about: "Space Age planet for Yuoki Industries with liquid unicomp seas." },
  { id: "reset-button-relocator", group: "own", repo: "jatmn/reset-button-relocator", about: "Moves the mod-settings reset button away from misclicks." },
  { id: "Yuoki", group: "yuoki", repo: "jatmn/Yuoki-Factorio-2.x", title: "Yuoki Industries" },
  { id: "yi_engines", group: "yuoki", repo: "jatmn/Yuoki-Engines-Factorio-2.x", title: "Engines" },
  { id: "yi_railway", group: "yuoki", repo: "jatmn/Yuoki-Railways-Factorio-2.0", title: "Railways" },
  { id: "z_yira_UP", group: "yuoki", repo: "jatmn/YIR-Uranium-Power-Trains-2.0", title: "YIR Uranium Power Trains" },
  { id: "z_yira_yuokirails", group: "yuoki", repo: "jatmn/YIR-Yuoki-Industries-Railroads-2.0", title: "YIR Yuoki Railroads" },
  { id: "z_yira_american", group: "yuoki", repo: "jatmn/YIR-Americans-2.0", title: "YIR Americans" },
  { id: "yi_pfw", group: "yuoki", repo: "jatmn/Yuoki-PFW-Factorio-2.x", title: "Profit from War" },
];

// "Where my time goes" groups, in display order. A repository joins the first area whose
// owners, repos, or name pattern match it; anything else is counted as Other.
export const focusAreas = [
  {
    key: "agents",
    label: "Coding agents & AI tooling",
    owners: ["Twigpine", "nightly-labs", "milind-soni", "kevincodex1", "hicap-oss", "pingdotgg", "openai"],
    repos: ["jatmn/Codex-warp", "jatmn/JiStats"],
  },
  { key: "jmodguard", label: "jModGuard", repos: ["jatmn/jModGuard"], note: "Discord moderation bot (Rust)" },
  {
    key: "printing",
    label: "3D printing",
    repos: ["jatmn/Deneb", "Ultimaker/CuraEngine", "tangency-labs/solidcraft", "VoronDesign/Voron-Documentation"],
  },
  {
    key: "games",
    label: "Games & Factorio mods",
    factorio: true,
    repos: ["jatmn/neon-convoy", "jatmn/promethium-asteroid-stacking", "jatmn/Factorio-Stone-Ammo", "MnHebi/Yuoki-Tech-Tree-Extra-Vanilla"],
    pattern: "factorio|yuoki|^yir-",
    note: "Yuoki Industries · Jat'z Distribution · Neon Convoy",
  },
  {
    key: "infra",
    label: "CI & developer infra",
    owners: ["pnpm", "CapSoftware"],
    repos: ["jatmn/MagicKites", "jatmn/github-runner-buildkite-plugin"],
  },
];

export const limits = { upstream: 6, upstreamAlso: 6, projects: 6 };
