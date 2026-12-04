import { createClient, createAccount } from "genlayer-js";
import { studionet } from "genlayer-js/chains";

/* ------------------------------------------------------------------ config */
const CONTRACT = "0xcee39fdE5c5CA4fcB71C2EDE1E9E2876778679D2";
const EXPLORER = "https://explorer-studio.genlayer.com";
const CACHE_KEY = `releaseproof.cache.${CONTRACT.toLowerCase()}`;
const ACTING_KEY = "releaseproof.acting";
const FEE_PARAMS = {
  leaderTimeunitsAllocation: 600n,
  validatorTimeunitsAllocation: 600n,
  executionBudgetPerRound: 20000000000000000n,
  totalMessageFees: 0n,
  appealRounds: 0n,
  rotations: [0n],
};

/* One build-time read of the deployed contract. A reviewer whose first live
   read lands during a Studio RPC limit still sees the real ledger instead of
   an empty table. The normal live read replaces this immediately. */
const SNAPSHOT = {
  at: "2026-12-04T10:20:00Z",
  stats: { releases: 3, verified: 2, pending: 1, repositories: 1 },
  releases: [
    {
      id: 3, submitter: "0x11549256fb90b6185e962e22641e8c9638e3c6b6",
      repo: "genlayerlabs/genlayer-js", tag: "v2.0.0", title: "",
      published_at: "", assets_count: 0, release_url: "", target_commitish: "",
      status: "pending", verified_at: 0, last_error: "",
    },
    {
      id: 2, submitter: "0x125d6517c30113c531ceba35f2640dc05baacf69",
      repo: "genlayerlabs/genlayer-js", tag: "v2.1.0", title: "v2.1.0",
      published_at: "2026-11-25T11:43:56Z", assets_count: 0,
      release_url: "https://github.com/genlayerlabs/genlayer-js/releases/tag/v2.1.0",
      target_commitish: "main", status: "verified", verified_at: 1796378121,
      last_error: "",
    },
    {
      id: 1, submitter: "0x125d6517c30113c531ceba35f2640dc05baacf69",
      repo: "genlayerlabs/genlayer-js", tag: "v2.2.0", title: "v2.2.0",
      published_at: "2026-11-26T13:38:29Z", assets_count: 0,
      release_url: "https://github.com/genlayerlabs/genlayer-js/releases/tag/v2.2.0",
      target_commitish: "main", status: "verified", verified_at: 1796378362,
      last_error: "",
    },
  ],
};

// Fixed demo keys. Public by design, generated for this demo, holding no funds.
// They exist only so the console can show the signing path without a wallet.
const DEMO_KEYS = [
  "0x14b5d342e74cb91a3294b90871fe31363c5bb3634065ac230a923cb2fb658d0e",
  "0xfe25a514662d9df5906f25def2775278be7ff1e2005f64a4c79a38059e876245",
  "0x8bc102efd6b65427d40055be08f6dd89c8c64d068858c7fa0b1f5681353fc908",
];
const DEMO_ACCOUNTS = DEMO_KEYS.map((key) => createAccount(key));
const TRANSPORT = /rate limit|-32029|fetch failed|failed to fetch|DOCTYPE|ECONNRESET|ETIMEDOUT|timed out|timeout|temporarily unavailable|not available|502|503|504/i;

/* -------------------------------------------------------------------- state */
const state = {
  releases: [],
  stats: null,
  filter: "all",
  query: "",
  acting: 0,
  loadedAt: 0,
  source: "live",
};

let client;
let detailId = null;

/* ------------------------------------------------------------------ helpers */
const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function shortAddress(value) {
  const text = String(value || "");
  return text.length > 12 ? `${text.slice(0, 6)}…${text.slice(-4)}` : text;
}

function toNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  const n = Number(String(value || 0));
  return Number.isFinite(n) ? n : 0;
}

function decode(value) {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object") return parsed;
    } catch (_) {
      return value;
    }
  }
  return value;
}

function normalizeRelease(raw) {
  const row = raw || {};
  return {
    id: String(row.id ?? ""),
    submitter: String(row.submitter ?? ""),
    repo: String(row.repo ?? ""),
    tag: String(row.tag ?? ""),
    title: String(row.title ?? ""),
    published_at: String(row.published_at ?? ""),
    assets_count: toNumber(row.assets_count),
    release_url: String(row.release_url ?? ""),
    target_commitish: String(row.target_commitish ?? ""),
    status: String(row.status ?? "pending").toLowerCase() === "verified" ? "verified" : "pending",
    verified_at: toNumber(row.verified_at),
    last_error: String(row.last_error ?? ""),
  };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

function shortDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${day} ${MONTHS[date.getUTCMonth()]} ${String(date.getUTCFullYear()).slice(2)}`;
}

function longDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(
    date.getUTCDate()
  ).padStart(2, "0")} ${String(date.getUTCHours()).padStart(2, "0")}:${String(
    date.getUTCMinutes()
  ).padStart(2, "0")} UTC`;
}

function unixLong(seconds) {
  const value = toNumber(seconds);
  if (!value) return "—";
  return longDate(new Date(value * 1000).toISOString());
}

function unixShort(seconds) {
  const value = toNumber(seconds);
  if (!value) return "—";
  return longDate(new Date(value * 1000).toISOString()).slice(0, 10);
}

function apiUrl(repo, tag) {
  return `https://api.github.com/repos/${repo}/releases/tags/${tag}`;
}

function repoParts(repo) {
  const index = repo.indexOf("/");
  if (index < 0) return { owner: repo, name: "" };
  return { owner: repo.slice(0, index), name: repo.slice(index + 1) };
}

function setText(id, text) {
  const node = $(id);
  if (node) node.textContent = text;
}

/* ------------------------------------------------------------------ network */
async function withRetry(fn, label) {
  let last;
  for (let attempt = 0; attempt < 7; attempt++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      const message = String((error && error.message) || error);
      if (!TRANSPORT.test(message)) throw error;
      setFooterStatus(`RETRY ${attempt + 1} · ${label.toUpperCase()}`);
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  throw last;
}

async function read(functionName, args = []) {
  return withRetry(
    async () =>
      decode(
        await client.readContract({
          address: CONTRACT,
          functionName,
          args,
        })
      ),
    `read ${functionName}`
  );
}

function leaderFailed(receipt) {
  const receipts =
    (receipt && receipt.consensus_data && receipt.consensus_data.leader_receipt) || [];
  const first = Array.isArray(receipts) ? receipts[0] : receipts;
  return String(first && first.execution_result).toUpperCase() === "ERROR";
}

function errorText(error) {
  let message = String((error && error.message) || error);
  const nested = error && error.cause && String(error.cause);
  if (nested && !message.includes(nested.slice(0, 30))) message += ` — ${nested}`;
  return message.replace(/\s+/g, " ").slice(0, 300);
}

function showTx(text, bad, hash) {
  const box = $("tx");
  clear(box);
  box.className = `tx${bad ? " bad" : ""}`;
  box.append(document.createTextNode(text));
  if (hash) {
    box.append(document.createTextNode("  "));
    const link = el("a", "", `${shortAddress(hash)} ↗`);
    link.href = `${EXPLORER}/tx/${hash}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    box.append(link);
  }
  box.hidden = false;
  clearTimeout(showTx.timer);
  if (!bad) {
    showTx.timer = setTimeout(() => {
      box.hidden = true;
    }, 9000);
  }
}
showTx.timer = 0;

async function sendWrite(functionName, args, onStatus) {
  const status = onStatus || (() => {});
  status("Requesting a Studio fee estimate…");
  const estimate = await withRetry(
    () => client.estimateTransactionFees(FEE_PARAMS),
    "fee estimate"
  );
  const fees = { distribution: estimate.distribution, feeValue: estimate.feeValue };
  status("Signing with the selected demo key…");
  const hash = await withRetry(
    () =>
      client.writeContract({
        address: CONTRACT,
        functionName,
        args,
        value: 0n,
        fees,
      }),
    functionName
  );
  showTx(`${functionName}: submitted. Waiting for FINALIZED…`, false, hash);
  status(`Submitted ${shortAddress(hash)}. Waiting for consensus (FINALIZED)…`);
  const receipt = await withRetry(
    () =>
      client.waitForTransactionReceipt({
        hash,
        status: "FINALIZED",
        retries: 240,
        interval: 3000,
      }),
    `${functionName} receipt`
  );
  if (leaderFailed(receipt)) {
    throw new Error("The contract refused this call. A failed check changes no state.");
  }
  showTx(`${functionName}: finalized.`, false, hash);
  return hash;
}

/* -------------------------------------------------------------------- cache */
function saveCache() {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        at: Date.now(),
        releases: state.releases,
        stats: state.stats,
      })
    );
  } catch (_) {
    /* storage may be unavailable */
  }
}

function readCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.releases)) return null;
    return {
      at: Number(parsed.at) || 0,
      releases: parsed.releases.map(normalizeRelease),
      stats: parsed.stats || null,
    };
  } catch (_) {
    return null;
  }
}

/* ------------------------------------------------------------------ render */
function setFooterStatus(text) {
  setText("footer-status", text);
}

function renderSkeleton() {
  const body = $("ledger-body");
  clear(body);
  for (const width of ["w90", "w70", "w80"]) {
    const row = el("tr", "skeleton-row");
    const cell = el("td");
    cell.colSpan = 8;
    cell.append(el("div", `skeleton-line ${width}`));
    row.append(cell);
    body.append(row);
  }
  const stats = $("stats").querySelectorAll(".stat-num");
  stats.forEach((node) => {
    node.textContent = "—";
    node.className = "stat-num skeleton-text";
  });
  setText("ledger-foot", "Reading the contract…");
}

function renderStats() {
  const stats = state.stats || { releases: 0, verified: 0, pending: 0, repositories: 0 };
  const values = [
    ["releases", String(toNumber(stats.releases))],
    ["verified", String(toNumber(stats.verified))],
    ["pending", String(toNumber(stats.pending))],
    ["repositories", String(toNumber(stats.repositories))],
  ];
  const nodes = $("stats").querySelectorAll(".stat-num");
  values.forEach(([key, text], index) => {
    const node = nodes[index];
    if (!node) return;
    node.textContent = text;
    node.className = "stat-num";
    if (key === "verified" && text !== "0") node.classList.add("lime");
    if (key === "pending" && text !== "0") node.classList.add("amber");
  });
  setText("count-all", String(state.releases.length));
  setText("count-verified", String(state.releases.filter((row) => row.status === "verified").length));
  setText("count-pending", String(state.releases.filter((row) => row.status === "pending").length));
}

function statusPill(status) {
  const pill = el("span", `pill pill-${status}`);
  pill.append(el("i"));
  pill.append(document.createTextNode(status === "verified" ? "VERIFIED" : "PENDING"));
  return pill;
}

function visibleReleases() {
  const query = state.query.trim().toLowerCase();
  return state.releases.filter((row) => {
    if (state.filter !== "all" && row.status !== state.filter) return false;
    if (!query) return true;
    return `${row.repo} ${row.tag} ${row.title}`.toLowerCase().includes(query);
  });
}

function renderLedger() {
  const body = $("ledger-body");
  clear(body);
  const rows = visibleReleases();
  if (rows.length === 0) {
    const tr = el("tr");
    const td = el("td");
    td.colSpan = 8;
    const empty = el("div", "empty");
    empty.append(el("b", "", state.releases.length ? "No release matches this view." : "The ledger is empty."));
    empty.append(
      document.createTextNode(
        state.releases.length
          ? "Clear the search or choose another status."
          : "Register a repository and tag, then ask the contract to check GitHub."
      )
    );
    td.append(empty);
    tr.append(td);
    body.append(tr);
  } else {
    for (const row of rows) body.append(ledgerRow(row));
  }
  const suffix = state.releases.length
    ? `${rows.length} shown · ${state.releases.length} on contract · newest first`
    : "No records yet · newest first";
  setText("ledger-foot", suffix);
  renderHeroTerminal();
}

function ledgerRow(row) {
  const tr = el("tr");
  tr.tabIndex = 0;
  tr.setAttribute("role", "link");
  tr.setAttribute("aria-label", `Release ${row.id}: ${row.repo} ${row.tag}, ${row.status}`);
  tr.addEventListener("click", () => {
    window.location.hash = `#/r/${encodeURIComponent(row.id)}`;
  });
  tr.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      window.location.hash = `#/r/${encodeURIComponent(row.id)}`;
    }
  });

  const idCell = el("td", "cell-id", `#${String(row.id).padStart(3, "0")}`);
  idCell.dataset.label = "ID";
  tr.append(idCell);

  const parts = repoParts(row.repo);
  const repoCell = el("td", "cell-repo");
  repoCell.dataset.label = "REPO";
  repoCell.append(el("span", "owner", `${parts.owner}/`));
  repoCell.append(document.createTextNode(parts.name));
  tr.append(repoCell);

  const tagCell = el("td", "cell-tag", row.tag);
  tagCell.dataset.label = "TAG";
  tr.append(tagCell);

  const titleCell = el("td", "cell-title", row.title || (row.status === "verified" ? "—" : "Not checked yet"));
  titleCell.dataset.label = "TITLE";
  tr.append(titleCell);

  const pubCell = el("td", "cell-date cell-published", shortDate(row.published_at));
  pubCell.dataset.label = "PUBLISHED";
  tr.append(pubCell);

  const checkCell = el("td", "cell-date cell-checked", row.verified_at ? unixShort(row.verified_at) : "—");
  checkCell.dataset.label = "CHECKED";
  tr.append(checkCell);

  const statusCell = el("td", "cell-status");
  statusCell.dataset.label = "STATUS";
  statusCell.append(statusPill(row.status));
  tr.append(statusCell);

  const openCell = el("td", "cell-open");
  const link = el("a", "row-link", "→");
  link.href = `#/r/${encodeURIComponent(row.id)}`;
  link.setAttribute("aria-label", `Open release ${row.id}`);
  link.addEventListener("click", (event) => event.stopPropagation());
  openCell.append(link);
  tr.append(openCell);
  return tr;
}

function readoutRow(key, value, lime) {
  const row = el("div", "readout-row");
  row.append(el("span", "readout-key", key));
  row.append(el("span", `readout-val${lime ? " lime" : ""}`, value));
  return row;
}

function renderHeroTerminal() {
  const box = $("hero-terminal");
  const stamp = $("hero-stamp");
  const latest = state.releases.find((row) => row.status === "verified");
  clear(box);
  if (!latest) {
    box.append(readoutRow("status", state.releases.length ? "no verified release yet" : "reading ledger", false));
    box.append(readoutRow("contract", shortAddress(CONTRACT), false));
    stamp.className = "stamp stamp-pending";
    stamp.textContent = "CLAIM NOT YET CHECKED";
    setText("hero-foot-left", "api.github.com");
    setText("hero-foot-right", "strict_eq · no model");
    return;
  }
  const parts = repoParts(latest.repo);
  box.append(readoutRow("repo", `${parts.owner}/${parts.name}`, false));
  box.append(readoutRow("tag_name", latest.tag, true));
  box.append(readoutRow("name", latest.title || latest.tag, false));
  box.append(readoutRow("published_at", shortDate(latest.published_at), false));
  box.append(readoutRow("target", latest.target_commitish || "—", false));
  box.append(readoutRow("assets", String(latest.assets_count), false));
  const ok = el("div", "readout-ok");
  ok.append(document.createTextNode("✓ strict_eq · every validator saw the same JSON"));
  box.append(ok);
  stamp.className = "stamp";
  clear(stamp);
  stamp.append(document.createTextNode("SOURCE"));
  stamp.append(el("br"));
  stamp.append(document.createTextNode("CHECKED"));
  stamp.append(el("small", "", unixShort(latest.verified_at)));
  setText("hero-foot-left", "api.github.com · 200 OK");
  setText("hero-foot-right", `release #${latest.id}`);
}

/* --------------------------------------------------------------- acting UI */
function buildClient() {
  client = createClient({ chain: studionet, account: DEMO_ACCOUNTS[state.acting] });
}

function renderActing() {
  const select = $("acting");
  clear(select);
  DEMO_ACCOUNTS.forEach((account, index) => {
    const option = el("option", "", `KEY ${String(index + 1).padStart(2, "0")} · ${shortAddress(account.address)}`);
    option.value = String(index);
    select.append(option);
  });
  select.value = String(state.acting);
  setText("submitter", DEMO_ACCOUNTS[state.acting].address);
}

function setActing(index) {
  state.acting = index;
  localStorage.setItem(ACTING_KEY, String(index));
  buildClient();
  renderActing();
  if (detailId) renderDetail(detailId);
}

/* ------------------------------------------------------------------ detail */
function detailFieldTable(rows) {
  const table = el("table", "fields");
  const body = el("tbody");
  for (const [key, value, options] of rows) {
    const tr = el("tr");
    tr.append(el("th", "", key));
    const td = el("td", options && options.lime ? "lime" : "", value);
    if (options && options.empty) td.className = "empty-val";
    tr.append(td);
    body.append(tr);
  }
  table.append(body);
  return table;
}

function sourceRow(key, value, tone) {
  const row = el("div", "source-row");
  row.append(el("span", "source-key", key));
  row.append(el("span", `source-val${tone ? ` ${tone}` : ""}`, value));
  return row;
}

async function renderDetail(id) {
  detailId = id;
  const root = $("detail-root");
  const cached = state.releases.find((row) => String(row.id) === String(id));
  if (!cached) {
    clear(root);
    root.append(el("div", "skeleton-line w40"));
    root.append(el("div", "skeleton-line w80"));
    root.append(el("div", "skeleton-line w60"));
    try {
      const row = normalizeRelease(await read("get_release", [String(id)]));
      state.releases = [row, ...state.releases.filter((item) => item.id !== row.id)];
    } catch (error) {
      clear(root);
      const box = el("div", "empty");
      box.append(el("b", "", "Release not found."));
      box.append(document.createTextNode(`${errorText(error)} `));
      const back = el("a", "back", "← Back to the ledger");
      back.href = "#/";
      box.append(back);
      root.append(box);
      return;
    }
  }
  const row = state.releases.find((item) => String(item.id) === String(id));
  if (!row) return;
  renderDetailRecord(row);
}

function renderDetailRecord(row) {
  const root = $("detail-root");
  clear(root);
  const parts = repoParts(row.repo);
  const verified = row.status === "verified";

  const back = el("a", "back", "← Ledger");
  back.href = "#/";
  root.append(back);

  const head = el("div", "detail-head");
  const headText = el("div");
  headText.append(el("p", "section-index", "03 / RELEASE RECORD"));
  const title = el("h1", "detail-repo");
  title.id = "detail-title";
  title.append(el("span", "owner", `${parts.owner}/`));
  title.append(document.createTextNode(parts.name));
  headText.append(title);
  const sub = el("div", "detail-sub");
  sub.append(el("span", "tag", row.tag));
  sub.append(el("span", "sep", "·"));
  sub.append(el("span", "", `RELEASE #${row.id}`));
  sub.append(el("span", "sep", "·"));
  sub.append(statusPill(row.status));
  headText.append(sub);
  headText.append(
    el(
      "p",
      "detail-id",
      `REGISTERED BY ${shortAddress(row.submitter)} · CONTRACT ${shortAddress(CONTRACT)}`
    )
  );
  head.append(headText);

  const stamp = el("div", `detail-stamp${verified ? "" : " pending"}`);
  if (verified) {
    stamp.append(document.createTextNode("SOURCE"));
    stamp.append(el("br"));
    stamp.append(document.createTextNode("CHECKED"));
    stamp.append(el("small", "", unixShort(row.verified_at)));
  } else {
    stamp.append(document.createTextNode("UNVERIFIED"));
    stamp.append(el("br"));
    stamp.append(document.createTextNode("CLAIM"));
    stamp.append(el("small", "", "NO CHECK YET"));
  }
  head.append(stamp);
  root.append(head);

  const grid = el("div", "detail-grid");
  const left = el("div");
  const right = el("aside", "detail-side");

  const block = el("div", "detail-block");
  const blockHead = el("div", "detail-block-head");
  blockHead.append(el("span", "", verified ? "VERIFIED FIELDS" : "CLAIM FIELDS"));
  blockHead.append(el("span", "mono", verified ? "FROM THE GITHUB RELEASE API" : "AWAITING A SOURCE CHECK"));
  block.append(blockHead);
  const fields = [
    ["RELEASE TITLE", row.title || "—", { empty: !row.title }],
    ["PUBLISHED AT", row.published_at ? longDate(row.published_at) : "—", { empty: !row.published_at }],
    ["TARGET COMMITISH", row.target_commitish || "—", { empty: !row.target_commitish }],
    ["ASSETS", verified ? String(row.assets_count) : "—", { empty: !verified }],
    ["RELEASE URL", row.release_url || "—", { empty: !row.release_url }],
    ["TAG_NAME", row.tag, { lime: true }],
    ["STATUS", verified ? "verified" : "pending", { lime: verified, empty: !verified }],
    ["VERIFIED AT", row.verified_at ? unixLong(row.verified_at) : "—", { empty: !row.verified_at }],
    ["SUBMITTER", row.submitter || "—", { empty: !row.submitter }],
  ];
  block.append(detailFieldTable(fields));
  left.append(block);

  const compareBlock = el("div", "detail-block detail-raw");
  const compareHead = el("div", "detail-block-head");
  compareHead.append(el("span", "", "WHAT CONSENSUS COMPARED"));
  compareHead.append(el("span", "mono", "strict_eq · exact string equality"));
  compareBlock.append(compareHead);
  const compare = el("ul", "compare");
  const items = [
    ["tag_name equals the registered tag", verified],
    ["name / title", verified],
    ["published_at", verified],
    ["html_url (https only)", verified],
    ["target_commitish", verified],
    ["asset count and first asset names", verified],
    ["draft flag is false", verified],
  ];
  for (const [text, ok] of items) {
    compare.append(el("li", ok ? "" : "pending-item", text));
  }
  compareBlock.append(compare);
  left.append(compareBlock);
  grid.append(left);

  const panel = el("div", "source-panel");
  panel.append(el("h3", "", "SOURCE CHECK"));
  panel.append(sourceRow("ENDPOINT", apiUrl(row.repo, row.tag)));
  panel.append(sourceRow("RESPONSE", verified ? "200 OK · JSON object" : "not fetched", verified ? "lime" : "amber"));
  panel.append(sourceRow("CHECKED AT", row.verified_at ? unixLong(row.verified_at) : "—"));
  panel.append(sourceRow("AGREEMENT", verified ? "all validators · strict_eq" : "none yet", verified ? "lime" : "amber"));
  panel.append(sourceRow("MODEL CALLS", "0"));
  if (row.last_error) panel.append(sourceRow("LAST ERROR", row.last_error, "amber"));

  const actions = el("div", "source-actions");
  if (verified && row.release_url) {
    const source = el("a", "btn btn-small", "Open GitHub release ↗");
    source.href = row.release_url;
    source.target = "_blank";
    source.rel = "noopener noreferrer";
    actions.append(source);
  }
  const verify = el("button", "btn btn-primary btn-small", verified ? "Re-verify now" : "Check against GitHub");
  verify.type = "button";
  verify.addEventListener("click", async () => {
    verify.disabled = true;
    const oldText = verify.textContent;
    verify.textContent = "Waiting for consensus…";
    try {
      await sendWrite("verify", [String(row.id)], (text) => {
        verify.textContent = text.length > 44 ? "Waiting for consensus…" : text;
      });
      await load();
      await renderDetail(row.id);
      showTx(`Release #${row.id} checked.`, false);
    } catch (error) {
      showTx(`Check failed: ${errorText(error)}`, true);
      verify.textContent = oldText;
    } finally {
      verify.disabled = false;
    }
  });
  actions.append(verify);
  panel.append(actions);
  if (!verified) {
    panel.append(
      el(
        "p",
        "detail-note",
        "This record is only a claim. Nothing from GitHub is stored yet, and the submitter cannot mark it verified. Run the check to make every validator read the release API."
      )
    );
  }
  right.append(panel);

  const note = el("div", "detail-note");
  note.append(el("b", "", verified ? "Trust the fields, not the badge. " : "Why this is separate. "));
  note.append(
    document.createTextNode(
      verified
        ? "The values above were returned by GitHub during a consensus round and compared with strict equality. The source link goes to the same release GitHub returned."
        : "Pending records are kept apart from verified ones on purpose. A failed fetch, a draft, a missing field or a different tag leaves this record exactly where it is."
    )
  );
  right.append(note);
  grid.append(right);
  root.append(grid);

  document.title = `${row.repo}@${row.tag} — ReleaseProof`;
}

/* ------------------------------------------------------------------ loading */
async function load() {
  if (!state.releases.length) {
    renderSkeleton();
  } else {
    renderStats();
    renderLedger();
    setFooterStatus("CHECKING STUDIO…");
  }
  try {
    const [rows, stats] = await Promise.all([read("list_releases", [0, 100]), read("stats", [])]);
    state.releases = (Array.isArray(rows) ? rows : []).map(normalizeRelease);
    state.stats = stats || {};
    state.loadedAt = Date.now();
    state.source = "live";
    saveCache();
    $("banner").hidden = true;
    renderStats();
    renderLedger();
    setFooterStatus(`LIVE · ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
  } catch (error) {
    const cached = readCache();
    const fallback = cached || (state.releases.length ? {
      at: state.loadedAt,
      releases: state.releases,
      stats: state.stats,
    } : null);
    if (fallback) {
      state.releases = fallback.releases;
      state.stats = fallback.stats;
      state.loadedAt = fallback.at;
      state.source = cached ? "cache" : "snapshot";
      renderStats();
      renderLedger();
      const banner = $("banner");
      $("banner-text").textContent = `Live read failed (${errorText(
        error
      )}). Showing the ${cached ? "last good read" : "build-time snapshot"} from ${new Date(fallback.at).toLocaleString()}. The chain state is unchanged; press Retry.`;
      banner.hidden = false;
      setFooterStatus(`${cached ? "CACHED" : "SNAPSHOT"} · ${new Date(fallback.at).toLocaleTimeString()}`);
    } else {
      $("ledger-body").replaceChildren();
      const row = el("tr");
      const cell = el("td");
      cell.colSpan = 8;
      const empty = el("div", "empty");
      empty.append(el("b", "", "Could not read the ledger."));
      empty.append(document.createTextNode(`${errorText(error)} `));
      const retry = el("button", "btn btn-small", "Try again");
      retry.type = "button";
      retry.addEventListener("click", () => load());
      empty.append(retry);
      cell.append(empty);
      row.append(cell);
      $("ledger-body").append(row);
      setText("ledger-foot", "No last-good read is stored on this device.");
      $("banner").hidden = true;
      setFooterStatus("OFFLINE");
    }
  }
}

/* ---------------------------------------------------------------- register */
function updateApiPreview() {
  const repo = $("repo").value.trim() || "owner/name";
  const tag = $("tag").value.trim() || "tag";
  $("api-preview").textContent = apiUrl(repo, tag);
}

function setFormStatus(text, tone) {
  const box = $("register-status");
  box.hidden = false;
  box.className = `form-status${tone ? ` ${tone}` : ""}`;
  box.textContent = text;
}

function validateClaim(repo, tag) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) {
    return "Enter a GitHub repository as owner/name with safe characters.";
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(tag)) {
    return "Enter a tag of 1–100 letters, digits, dots, hyphens or underscores, starting with a letter or digit.";
  }
  return "";
}

async function submitRegistration(event) {
  event.preventDefault();
  const repo = $("repo").value.trim();
  const tag = $("tag").value.trim();
  const problem = validateClaim(repo, tag);
  if (problem) {
    setFormStatus(problem, "bad");
    $("repo").classList.toggle("is-bad", !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\//.test(repo));
    $("tag").classList.toggle("is-bad", !/^[A-Za-z0-9]/.test(tag));
    return;
  }
  $("repo").classList.remove("is-bad");
  $("tag").classList.remove("is-bad");
  const button = $("register-submit");
  button.disabled = true;
  setFormStatus("Requesting a Studio fee estimate…", "");
  try {
    const hash = await sendWrite("register", [repo, tag], (text) => setFormStatus(text, ""));
    await load();
    const created = state.releases.find(
      (row) =>
        row.repo.toLowerCase() === repo.toLowerCase() && row.tag.toLowerCase() === tag.toLowerCase()
    );
    setFormStatus(
      created
        ? `Pending claim #${created.id} registered. Opening the record…`
        : "Claim registered. Opening the ledger…",
      "ok"
    );
    $("register-form").reset();
    updateApiPreview();
    if (created) {
      window.location.hash = `#/r/${encodeURIComponent(created.id)}`;
    }
    showTx(`register: finalized.`, false, hash);
  } catch (error) {
    const message = errorText(error);
    setFormStatus(
      /already registered/i.test(message)
        ? `${message} Open the existing record from the ledger instead.`
        : message,
      "bad"
    );
    showTx(`Register failed: ${message}`, true);
  } finally {
    button.disabled = false;
  }
}

/* ----------------------------------------------------------------- routing */
function setView(name) {
  $("view-ledger").hidden = name !== "ledger";
  $("view-register").hidden = name !== "register";
  $("view-detail").hidden = name !== "detail";
  document.querySelectorAll("[data-nav]").forEach((link) => {
    link.classList.toggle("is-active", link.dataset.nav === name);
  });
}

function route() {
  const hash = window.location.hash || "#/";
  if (hash.startsWith("#/r/")) {
    const id = decodeURIComponent(hash.slice(4));
    detailId = id;
    setView("detail");
    window.scrollTo({ top: 0, behavior: "instant" });
    renderDetail(id);
    return;
  }
  detailId = null;
  document.title = "ReleaseProof — release claims, checked at the source";
  if (hash.startsWith("#/register")) {
    setView("register");
    window.scrollTo({ top: 0, behavior: "instant" });
    updateApiPreview();
    return;
  }
  setView("ledger");
  if (hash === "#ledger") {
    const ledger = $("ledger");
    if (ledger) ledger.scrollIntoView({ behavior: "smooth", block: "start" });
  } else {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

/* -------------------------------------------------------------------- wire */
function wire() {
  $("refresh").addEventListener("click", () => load());
  $("banner-retry").addEventListener("click", () => load());
  $("search").addEventListener("input", (event) => {
    state.query = event.target.value;
    renderLedger();
  });
  document.querySelectorAll("[data-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      state.filter = button.dataset.filter;
      document.querySelectorAll("[data-filter]").forEach((other) => {
        other.classList.toggle("is-on", other === button);
      });
      renderLedger();
    });
  });
  $("acting").addEventListener("change", (event) => {
    setActing(Number(event.target.value) || 0);
  });
  $("repo").addEventListener("input", updateApiPreview);
  $("tag").addEventListener("input", updateApiPreview);
  $("register-form").addEventListener("submit", submitRegistration);
  window.addEventListener("hashchange", route);

  const footerContract = $("footer-contract");
  footerContract.textContent = CONTRACT;
  footerContract.href = `${EXPLORER}/address/${CONTRACT}`;
}

/* -------------------------------------------------------------------- boot */
(function boot() {
  const storedActing = Number(localStorage.getItem(ACTING_KEY) || "0");
  state.acting = Number.isInteger(storedActing) && storedActing >= 0 && storedActing < DEMO_KEYS.length ? storedActing : 0;
  buildClient();
  renderActing();
  wire();
  route();
  state.releases = SNAPSHOT.releases.map(normalizeRelease);
  state.stats = SNAPSHOT.stats;
  state.loadedAt = Date.parse(SNAPSHOT.at);
  state.source = "snapshot";
  renderStats();
  renderLedger();
  setFooterStatus(`SNAPSHOT · ${new Date(state.loadedAt).toLocaleTimeString()}`);
  load();
})();
