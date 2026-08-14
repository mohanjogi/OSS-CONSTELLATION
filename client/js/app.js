const API = "/api";

/* ---------------------------------------------------------------------
   Small fetch helper with consistent error surfacing
--------------------------------------------------------------------- */
async function api(pathAndQuery) {
  const res = await fetch(`${API}${pathAndQuery}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return body;
}

/* ---------------------------------------------------------------------
   Header stats
--------------------------------------------------------------------- */
async function loadStats() {
  const strip = document.getElementById("statStrip");
  try {
    const s = await api("/stats");
    strip.innerHTML = `
      <span><b>${s.developers}</b> developers</span>
      <span><b>${s.repositories}</b> repos</span>
      <span><b>${s.languages}</b> languages</span>
      <span><b>${s.contributions}</b> contributions</span>
    `;
  } catch (err) {
    strip.innerHTML = `<span class="stat-loading">${escapeHtml(err.message)}</span>`;
  }
}

/* ---------------------------------------------------------------------
   Search
--------------------------------------------------------------------- */
const searchForm = document.getElementById("searchForm");
const searchInput = document.getElementById("searchInput");
const searchResults = document.getElementById("searchResults");

searchForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const term = searchInput.value.trim();
  if (term.length < 2) return;

  searchResults.hidden = false;
  searchResults.innerHTML = `<div class="search-empty">Searching…</div>`;

  try {
    const { developers, repositories } = await api(`/search?q=${encodeURIComponent(term)}`);
    if (developers.length === 0 && repositories.length === 0) {
      searchResults.innerHTML = `<div class="search-empty">No matches. Try a different name, or seed more data.</div>`;
      return;
    }

    let html = "";
    if (developers.length) {
      html += `<div class="result-group-label">Developers</div>`;
      html += developers
        .map(
          (d) => `<div class="search-result-item" data-login="${escapeHtml(d.login)}">
            <span class="name">${escapeHtml(d.name || d.login)} <span class="meta">@${escapeHtml(d.login)}</span></span>
            <span class="meta">${d.followers} followers</span>
          </div>`
        )
        .join("");
    }
    if (repositories.length) {
      html += `<div class="result-group-label">Repositories</div>`;
      html += repositories
        .map(
          (r) => `<div class="search-result-item">
            <span class="name">${escapeHtml(r.fullName)}</span>
            <span class="meta">★ ${r.stars}</span>
          </div>`
        )
        .join("");
    }
    searchResults.innerHTML = html;

    searchResults.querySelectorAll(".search-result-item[data-login]").forEach((el) => {
      el.addEventListener("click", () => focusDeveloper(el.dataset.login));
    });
  } catch (err) {
    searchResults.innerHTML = `<div class="search-empty">${escapeHtml(err.message)}</div>`;
  }
});

/* ---------------------------------------------------------------------
   Graph rendering (d3 force-directed "constellation")
--------------------------------------------------------------------- */
const svg = d3.select("#graphSvg");
const graphFrame = document.querySelector(".graph-frame");
const graphLoading = document.getElementById("graphLoading");
const graphEmpty = document.getElementById("graphEmpty");
const graphError = document.getElementById("graphError");
let simulation = null;

function frameSize() {
  const rect = graphFrame.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

function showGraphState(state, message) {
  graphLoading.hidden = state !== "loading";
  graphEmpty.hidden = state !== "empty";
  graphError.hidden = state !== "error";
  if (state === "error") graphError.innerHTML = `<p><strong>Couldn't load the graph.</strong></p><p>${escapeHtml(message || "")}</p>`;
}

function renderGraph(nodesRaw, linksRaw) {
  const { width, height } = frameSize();
  svg.attr("viewBox", [0, 0, width, height]);
  svg.selectAll("*").remove();

  const g = svg.append("g");

  svg.call(
    d3.zoom()
      .scaleExtent([0.4, 3])
      .on("zoom", (event) => g.attr("transform", event.transform))
  );

  const color = { Developer: "var(--gold)", Repository: "var(--teal)", Language: "var(--coral)" };
  const radius = { Developer: 6, Repository: 5, Language: 8 };

  simulation = d3
    .forceSimulation(nodesRaw)
    .force("link", d3.forceLink(linksRaw).id((d) => d.id).distance(70).strength(0.4))
    .force("charge", d3.forceManyBody().strength(-90))
    .force("center", d3.forceCenter(width / 2, height / 2))
    .force("collide", d3.forceCollide().radius((d) => radius[d.type] + 6));

  const link = g
    .append("g")
    .selectAll("line")
    .data(linksRaw)
    .join("line")
    .attr("class", "link");

  const node = g
    .append("g")
    .selectAll("circle")
    .data(nodesRaw)
    .join("circle")
    .attr("r", (d) => radius[d.type])
    .attr("fill", (d) => color[d.type])
    .style("filter", (d) => `drop-shadow(0 0 4px ${color[d.type]})`)
    .style("cursor", "pointer")
    .call(drag(simulation));

  node.append("title").text((d) => d.label);

  const label = g
    .append("g")
    .selectAll("text")
    .data(nodesRaw.filter((d) => d.type !== "Language" ? Math.random() < 0.35 : true))
    .join("text")
    .attr("class", "node-label")
    .attr("dx", 9)
    .attr("dy", 3)
    .text((d) => d.label);

  node.on("click", (_event, d) => {
    if (d.type === "Developer") focusDeveloper(d.id);
  });

  simulation.on("tick", () => {
    link
      .attr("x1", (d) => d.source.x)
      .attr("y1", (d) => d.source.y)
      .attr("x2", (d) => d.target.x)
      .attr("y2", (d) => d.target.y);
    node.attr("cx", (d) => d.x).attr("cy", (d) => d.y);
    label.attr("x", (d) => d.x).attr("y", (d) => d.y);
  });
}

function drag(sim) {
  function started(event, d) {
    if (!event.active) sim.alphaTarget(0.25).restart();
    d.fx = d.x;
    d.fy = d.y;
  }
  function dragged(event, d) {
    d.fx = event.x;
    d.fy = event.y;
  }
  function ended(event, d) {
    if (!event.active) sim.alphaTarget(0);
    d.fx = null;
    d.fy = null;
  }
  return d3.drag().on("start", started).on("drag", dragged).on("end", ended);
}

async function loadSnapshot() {
  showGraphState("loading");
  try {
    const { edges } = await api("/snapshot?limit=180");
    if (edges.length === 0) {
      showGraphState("empty");
      return;
    }

    const nodesMap = new Map();
    const links = [];

    for (const e of edges) {
      if (!nodesMap.has(e.devLogin)) {
        nodesMap.set(e.devLogin, { id: e.devLogin, label: e.devLogin, type: "Developer" });
      }
      if (!nodesMap.has(e.repoName)) {
        nodesMap.set(e.repoName, { id: e.repoName, label: e.repoName, type: "Repository" });
      }
      links.push({ source: e.devLogin, target: e.repoName });

      if (e.language) {
        const langId = `lang:${e.language}`;
        if (!nodesMap.has(langId)) {
          nodesMap.set(langId, { id: langId, label: e.language, type: "Language" });
        }
        links.push({ source: e.repoName, target: langId });
      }
    }

    showGraphState("none");
    renderGraph([...nodesMap.values()], links);
  } catch (err) {
    showGraphState("error", err.message);
  }
}

/* ---------------------------------------------------------------------
   Focus a single developer's neighborhood
--------------------------------------------------------------------- */
async function focusDeveloper(login) {
  document.getElementById("stageTitle").textContent = `${login}'s neighborhood`;
  document.getElementById("stageSub").textContent = "Repositories they contribute to, and who they follow.";
  document.getElementById("searchResults").hidden = true;
  document.getElementById("graphStage").scrollIntoView({ behavior: "smooth", block: "start" });

  showGraphState("loading");
  try {
    const data = await api(`/developer/${encodeURIComponent(login)}`);
    const nodesMap = new Map();
    const links = [];

    nodesMap.set(login, { id: login, label: login, type: "Developer" });

    for (const repo of data.repositories) {
      if (!repo.fullName) continue;
      nodesMap.set(repo.fullName, { id: repo.fullName, label: repo.fullName, type: "Repository" });
      links.push({ source: login, target: repo.fullName });
      if (repo.language) {
        const langId = `lang:${repo.language}`;
        if (!nodesMap.has(langId)) nodesMap.set(langId, { id: langId, label: repo.language, type: "Language" });
        links.push({ source: repo.fullName, target: langId });
      }
    }
    for (const f of data.following) {
      if (!nodesMap.has(f)) nodesMap.set(f, { id: f, label: f, type: "Developer" });
      links.push({ source: login, target: f });
    }
    for (const f of data.followers) {
      if (!nodesMap.has(f)) nodesMap.set(f, { id: f, label: f, type: "Developer" });
      links.push({ source: f, target: login });
    }

    showGraphState("none");
    renderGraph([...nodesMap.values()], links);

    // pre-fill the query cards for convenience
    document.getElementById("pathFrom").value = login;
    document.getElementById("recLogin").value = login;
  } catch (err) {
    showGraphState("error", err.message);
  }
}

/* ---------------------------------------------------------------------
   Query card: collaboration path
--------------------------------------------------------------------- */
document.getElementById("pathForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const from = document.getElementById("pathFrom").value.trim();
  const to = document.getElementById("pathTo").value.trim();
  const out = document.getElementById("pathResult");
  out.innerHTML = `<div class="qr-loading">Searching…</div>`;

  try {
    const data = await api(`/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    if (!data.found) {
      out.innerHTML = `<div class="qr-empty">${escapeHtml(data.message)}</div>`;
      return;
    }
    const chain = data.nodes
      .map((n) => `<span class="path-node n-${n.label}">${escapeHtml(n.display)}</span>`)
      .join(`<span class="path-arrow">→</span>`);
    out.innerHTML = `<p class="qr-empty" style="margin-bottom:8px">${data.hops} hop${data.hops === 1 ? "" : "s"}</p><div class="path-chain">${chain}</div>`;
  } catch (err) {
    out.innerHTML = `<div class="qr-error">${escapeHtml(err.message)}</div>`;
  }
});

/* ---------------------------------------------------------------------
   Query card: recommendations
--------------------------------------------------------------------- */
document.getElementById("recForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const login = document.getElementById("recLogin").value.trim();
  const out = document.getElementById("recResult");
  out.innerHTML = `<div class="qr-loading">Thinking…</div>`;

  try {
    const { recommendations } = await api(`/recommendations/${encodeURIComponent(login)}`);
    if (recommendations.length === 0) {
      out.innerHTML = `<div class="qr-empty">No recommendations yet — this developer may not share any repos with others in the graph.</div>`;
      return;
    }
    out.innerHTML = recommendations
      .map(
        (r) => `<div class="rec-item">
          <div class="title">${escapeHtml(r.fullName)} <span class="meta">★ ${r.stars}</span></div>
          <div class="sub">${r.peerCount} collaborator${r.peerCount === 1 ? "" : "s"} also work here — incl. ${escapeHtml(r.sampleContributors.slice(0, 3).join(", "))}</div>
        </div>`
      )
      .join("");
  } catch (err) {
    out.innerHTML = `<div class="qr-error">${escapeHtml(err.message)}</div>`;
  }
});

/* ---------------------------------------------------------------------
   Query card: bridge developers
--------------------------------------------------------------------- */
async function loadLanguageOptions() {
  const a = document.getElementById("bridgeA");
  const b = document.getElementById("bridgeB");
  try {
    const { languages } = await api("/languages");
    const opts = languages.map((l) => `<option value="${escapeHtml(l.name)}">${escapeHtml(l.name)} (${l.repoCount})</option>`).join("");
    a.innerHTML = opts;
    b.innerHTML = opts;
    if (languages.length > 1) b.selectedIndex = 1;
  } catch (err) {
    a.innerHTML = `<option>—</option>`;
    b.innerHTML = `<option>—</option>`;
  }
}

document.getElementById("bridgeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const languageA = document.getElementById("bridgeA").value;
  const languageB = document.getElementById("bridgeB").value;
  const out = document.getElementById("bridgeResult");
  out.innerHTML = `<div class="qr-loading">Scanning…</div>`;

  try {
    const { developers } = await api(`/bridges?languageA=${encodeURIComponent(languageA)}&languageB=${encodeURIComponent(languageB)}`);
    if (developers.length === 0) {
      out.innerHTML = `<div class="qr-empty">No one bridges these two communities yet in the loaded data.</div>`;
      return;
    }
    out.innerHTML = developers
      .map(
        (d) => `<div class="bridge-item">
          <div class="title">${escapeHtml(d.name || d.login)} <span class="meta">@${escapeHtml(d.login)}</span></div>
          <div class="sub">${escapeHtml(d.repos.slice(0, 3).join(", "))}</div>
        </div>`
      )
      .join("");
  } catch (err) {
    out.innerHTML = `<div class="qr-error">${escapeHtml(err.message)}</div>`;
  }
});

/* ---------------------------------------------------------------------
   Utilities
--------------------------------------------------------------------- */
function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(loadSnapshot, 300);
});

/* ---------------------------------------------------------------------
   Boot
--------------------------------------------------------------------- */
loadStats();
loadSnapshot();
loadLanguageOptions();
