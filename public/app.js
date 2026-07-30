const state = {
  events: [],
  filteredEvents: [],
  selectedEvent: null,
  filter: "all",
  activeView: "feed",
  claims: readJson("atlas-claims", []),
  briefing: readJson("atlas-latest-briefing", null),
  sourceStatus: "connecting",
  tourStep: 0,
};

const COLORS = {
  seismic: "#ff705d",
  wildfire: "#f2b84b",
  storm: "#4bd8e8",
  volcano: "#e86cd5",
  flood: "#67a9ff",
  ice: "#d9f8ff",
  environment: "#c9f45b",
};

const TOUR = [
  {
    icon: "globe-2",
    title: "The world is the workspace",
    copy: "Atlas opens directly into live public-source events. Pan, zoom, filter, and select any signal to inspect its evidence instead of trusting a dramatic marker.",
  },
  {
    icon: "fingerprint",
    title: "Every event has a lineage",
    copy: "Source time, ingestion time, provider, classification, and SHA-256 content hash travel with each normalized event.",
  },
  {
    icon: "network",
    title: "Crystallize evidence into claims",
    copy: "Select an event and create an observed, derived, estimated, or hypothesized claim. The classification stays explicit and the source remains attached.",
  },
  {
    icon: "sparkles",
    title: "AI briefs, evidence governs",
    copy: "Gemini can synthesize the current window, but it cannot silently promote a narrative into fact. Findings must cite event IDs and carry caveats.",
  },
  {
    icon: "package-check",
    title: "Take the context with you",
    copy: "Export claims as Warper Keeper-compatible Trapper bundles so humans and agents can verify and reuse the same evidence outside Atlas.",
  },
];

const map = new maplibregl.Map({
  container: "map",
  style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
  center: [8, 24],
  zoom: 1.55,
  minZoom: 1,
  maxZoom: 12,
  attributionControl: true,
});

map.dragRotate.disable();
map.touchZoomRotate.disableRotation();

document.addEventListener("DOMContentLoaded", () => {
  bindUi();
  updateClaimCount();
  setupTour();
  lucide.createIcons();
  if (!localStorage.getItem("atlas-tour-complete")) openTour();
});

map.on("load", async () => {
  configureMapLayers();
  await loadEvents();
});

function bindUi() {
  document.querySelectorAll(".rail-button").forEach((button) => {
    button.addEventListener("click", () => setView(button.dataset.view));
  });

  document.querySelectorAll(".filter-chip").forEach((button) => {
    button.addEventListener("click", () => setFilter(button.dataset.filter));
  });

  document.getElementById("zoom-in").addEventListener("click", () => map.zoomIn());
  document.getElementById("zoom-out").addEventListener("click", () => map.zoomOut());
  document.getElementById("reset-map").addEventListener("click", () => {
    map.flyTo({ center: [8, 24], zoom: 1.55, essential: true });
  });
  document.getElementById("detail-close").addEventListener("click", closeDetail);
  document.getElementById("panel-close").addEventListener("click", closeMobilePanel);
  document.getElementById("briefing-button").addEventListener("click", generateBriefing);
  document.getElementById("tour-button").addEventListener("click", openTour);
}

function configureMapLayers() {
  map.addSource("atlas-events", {
    type: "geojson",
    data: emptyFeatureCollection(),
    cluster: true,
    clusterMaxZoom: 8,
    clusterRadius: 42,
  });

  map.addLayer({
    id: "event-clusters",
    type: "circle",
    source: "atlas-events",
    filter: ["has", "point_count"],
    paint: {
      "circle-color": "#171a15",
      "circle-stroke-color": "#c9f45b",
      "circle-stroke-width": 2,
      "circle-radius": ["step", ["get", "point_count"], 17, 12, 21, 35, 27],
      "circle-opacity": 0.92,
    },
  });

  map.addLayer({
    id: "event-cluster-count",
    type: "symbol",
    source: "atlas-events",
    filter: ["has", "point_count"],
    layout: {
      "text-field": ["get", "point_count_abbreviated"],
      "text-font": ["Open Sans Bold"],
      "text-size": 10,
    },
    paint: { "text-color": "#f2f5ec" },
  });

  map.addLayer({
    id: "event-points-halo",
    type: "circle",
    source: "atlas-events",
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 7, 8, 12],
      "circle-color": ["get", "color"],
      "circle-opacity": 0.16,
    },
  });

  map.addLayer({
    id: "event-points",
    type: "circle",
    source: "atlas-events",
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 1, 3.5, 8, 6],
      "circle-color": ["get", "color"],
      "circle-stroke-color": "#11130f",
      "circle-stroke-width": 1.5,
    },
  });

  map.on("click", "event-clusters", async (event) => {
    const features = map.queryRenderedFeatures(event.point, { layers: ["event-clusters"] });
    const clusterId = features[0]?.properties?.cluster_id;
    const zoom = await map.getSource("atlas-events").getClusterExpansionZoom(clusterId);
    map.easeTo({ center: features[0].geometry.coordinates, zoom });
  });

  map.on("click", "event-points", (event) => {
    const id = event.features?.[0]?.properties?.id;
    const selected = state.events.find((item) => item.id === id);
    if (selected) selectEvent(selected);
  });

  ["event-clusters", "event-points"].forEach((layer) => {
    map.on("mouseenter", layer, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", layer, () => {
      map.getCanvas().style.cursor = "";
    });
  });
}

async function loadEvents() {
  setSystemStatus("connecting", "OPENING");
  try {
    const response = await fetch("/api/events");
    const payload = await response.json();
    if (!response.ok && !payload.events?.length) throw new Error("No event feeds available");

    state.events = payload.events || [];
    state.sourceStatus = payload.status;
    document.getElementById("event-count").textContent = String(state.events.length);
    setSystemStatus(
      payload.status === "complete" ? "online" : "partial",
      payload.status === "complete" ? "LIVE" : "PARTIAL",
    );
    applyFilter();
  } catch (error) {
    state.sourceStatus = "blocked";
    setSystemStatus("blocked", "OFFLINE");
    renderError(error.message);
  }
}

function setFilter(filter) {
  state.filter = filter;
  document.querySelectorAll(".filter-chip").forEach((button) => {
    button.classList.toggle("active", button.dataset.filter === filter);
  });
  applyFilter();
}

function applyFilter() {
  state.filteredEvents =
    state.filter === "all"
      ? [...state.events]
      : state.events.filter((event) => event.category === state.filter);

  updateMapData();
  if (state.activeView === "feed") renderFeed();
}

function updateMapData() {
  const source = map.getSource("atlas-events");
  if (!source) return;
  source.setData({
    type: "FeatureCollection",
    features: state.filteredEvents
      .filter(
        (event) =>
          Array.isArray(event.coordinates) &&
          event.coordinates.length >= 2 &&
          event.coordinates.every(Number.isFinite),
      )
      .map((event) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: event.coordinates },
        properties: {
          id: event.id,
          title: event.title,
          category: event.category,
          severity: event.severity,
          color: COLORS[event.category] || COLORS.environment,
        },
      })),
  });
}

function setView(view) {
  state.activeView = view;
  document.querySelectorAll(".rail-button").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
  });

  if (view === "feed") renderFeed();
  if (view === "claims") renderClaims();
  if (view === "briefing") renderBriefing();
  openMobilePanel();
}

function renderFeed() {
  setPanelHeading("LIVE WINDOW", "Event Feed");
  const content = document.getElementById("panel-content");
  const high = state.filteredEvents.filter((event) =>
    ["high", "critical"].includes(event.severity),
  ).length;
  const providers = new Set(state.filteredEvents.map((event) => event.source?.provider)).size;

  content.innerHTML = `
    <div class="feed-summary">
      <div class="metric"><span>Showing</span><strong>${state.filteredEvents.length}</strong></div>
      <div class="metric"><span>High</span><strong>${high}</strong></div>
      <div class="metric"><span>Sources</span><strong>${providers}</strong></div>
    </div>
    <div class="event-list">
      ${
        state.filteredEvents.length
          ? state.filteredEvents
              .map(
                (event) => `
                  <button class="event-card ${state.selectedEvent?.id === event.id ? "selected" : ""}" data-event-id="${escapeHtml(event.id)}">
                    <span class="event-beacon ${escapeHtml(event.category)}"></span>
                    <span>
                      <span class="event-title">${escapeHtml(event.title)}</span>
                      <span class="event-meta">
                        <span>${escapeHtml(event.source?.provider || "Unknown")}</span>
                        <span>${formatRelative(event.sourceTimestamp)}</span>
                        <span>${escapeHtml(event.evidenceClass)}</span>
                      </span>
                    </span>
                    <span class="risk-badge ${escapeHtml(event.severity)}">${escapeHtml(event.severity)}</span>
                  </button>
                `,
              )
              .join("")
          : `<div class="empty-state"><p>No events match this filter in the current source window.</p></div>`
      }
    </div>
  `;

  content.querySelectorAll("[data-event-id]").forEach((card) => {
    card.addEventListener("click", () => {
      const event = state.events.find((item) => item.id === card.dataset.eventId);
      if (event) selectEvent(event);
    });
  });
}

function selectEvent(event) {
  state.selectedEvent = event;
  renderFeed();
  document.getElementById("detail-category").textContent =
    `${event.category} / ${event.evidenceClass}`;
  document.getElementById("detail-title").textContent = event.title;
  document.getElementById("detail-body").innerHTML = `
    <p class="detail-summary">${escapeHtml(event.summary)}</p>
    <div class="fact-grid">
      <div class="fact"><span class="fact-label">Provider</span><span class="fact-value">${escapeHtml(event.source?.provider)}</span></div>
      <div class="fact"><span class="fact-label">Status</span><span class="fact-value">${escapeHtml(event.verificationStatus)}</span></div>
      <div class="fact"><span class="fact-label">Source time</span><span class="fact-value">${formatDate(event.sourceTimestamp)}</span></div>
      <div class="fact"><span class="fact-label">Observed</span><span class="fact-value">${formatDate(event.observedAt)}</span></div>
      <div class="fact"><span class="fact-label">Coordinates</span><span class="fact-value">${event.coordinates.map((value) => Number(value).toFixed(3)).join(", ")}</span></div>
      <div class="fact"><span class="fact-label">Content hash</span><span class="fact-value" title="${escapeHtml(event.contentHash)}">${escapeHtml(event.contentHash?.slice(0, 18))}...</span></div>
    </div>
    <div class="drawer-actions">
      <button class="command-button" id="create-claim"><i data-lucide="network"></i>Create claim</button>
      <button class="secondary-button" id="watch-event"><i data-lucide="eye"></i>Watch</button>
      <a class="secondary-button text-link" href="${escapeAttribute(event.source?.url)}" target="_blank" rel="noopener noreferrer"><i data-lucide="external-link"></i>Open source</a>
    </div>
  `;
  document.getElementById("detail-drawer").classList.add("open");
  document.getElementById("detail-drawer").setAttribute("aria-hidden", "false");
  document.getElementById("create-claim").addEventListener("click", () => openClaimComposer(event));
  document.getElementById("watch-event").addEventListener("click", () => {
    toggleWatch(event.id);
    toast(isWatched(event.id) ? "Event added to your watchlist" : "Event removed from your watchlist");
  });
  lucide.createIcons();
  map.flyTo({ center: event.coordinates, zoom: Math.max(map.getZoom(), 4), essential: true });
}

function closeDetail() {
  document.getElementById("detail-drawer").classList.remove("open");
  document.getElementById("detail-drawer").setAttribute("aria-hidden", "true");
}

function openClaimComposer(event) {
  closeDetail();
  state.activeView = "claims";
  document.querySelectorAll(".rail-button").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === "claims");
  });
  setPanelHeading("CLAIM FACTORY", "Crystallize Evidence");
  const content = document.getElementById("panel-content");
  content.innerHTML = `
    <form class="claim-form" id="claim-form">
      <div class="section-block">
        <span class="fact-label">Evidence</span>
        <p>${escapeHtml(event.title)}</p>
        <span class="source-pill">${escapeHtml(event.id)}</span>
      </div>
      <label class="field-label">
        Durable statement
        <textarea id="claim-statement" required maxlength="1000">${escapeHtml(event.title)}</textarea>
      </label>
      <label class="field-label">
        Claim class
        <select id="claim-class">
          <option value="OBSERVED">Observed - directly in source</option>
          <option value="DERIVED">Derived - deterministic calculation</option>
          <option value="ESTIMATED">Estimated - declared assumptions</option>
          <option value="HYPOTHESIZED">Hypothesized - awaiting evidence</option>
        </select>
      </label>
      <button class="command-button" type="submit"><i data-lucide="snowflake"></i>Crystallize claim</button>
    </form>
  `;
  document.getElementById("claim-form").addEventListener("submit", async (submitEvent) => {
    submitEvent.preventDefault();
    await createClaim(event);
  });
  lucide.createIcons();
  openMobilePanel();
}

async function createClaim(event) {
  const createdAt = new Date().toISOString();
  const claim = {
    contractVersion: "dreamnet-claim/1",
    id: `claim-${crypto.randomUUID()}`,
    statement: document.getElementById("claim-statement").value.trim(),
    claimClass: document.getElementById("claim-class").value,
    status: "unverified",
    evidenceIds: [event.id],
    sourceRefs: [
      {
        eventId: event.id,
        provider: event.source?.provider,
        url: event.source?.url,
        contentHash: event.contentHash,
      },
    ],
    challenges: [],
    contradictions: [],
    confidence: null,
    confidenceBasis: "not-calibrated",
    createdAt,
    updatedAt: createdAt,
  };
  claim.hash = await hashCanonical(claim);
  state.claims.unshift(claim);
  localStorage.setItem("atlas-claims", JSON.stringify(state.claims));
  updateClaimCount();
  toast("Claim crystallized with evidence and hash");
  renderClaims();
}

function renderClaims() {
  setPanelHeading("LIVING KNOWLEDGE", "Claims");
  const content = document.getElementById("panel-content");
  content.innerHTML = state.claims.length
    ? `
      <div class="section-block">
        <h3>${state.claims.length} local claims</h3>
        <p>These claims live in your browser until a DreamNet Claim Factory gateway is connected.</p>
        <button class="secondary-button" id="export-all"><i data-lucide="package-check"></i>Export Trapper</button>
      </div>
      ${state.claims
        .map(
          (claim) => `
            <article class="claim-card">
              <span class="class-badge">${escapeHtml(claim.claimClass)}</span>
              <p class="claim-statement">${escapeHtml(claim.statement)}</p>
              <div class="claim-meta">
                <span>${escapeHtml(claim.status)}</span>
                <span>${claim.evidenceIds.length} evidence</span>
                <span>${formatRelative(claim.createdAt)}</span>
              </div>
              <div class="claim-hash" title="${escapeHtml(claim.hash)}">${escapeHtml(claim.hash)}</div>
            </article>
          `,
        )
        .join("")}
    `
    : `
      <div class="empty-state">
        <i data-lucide="network"></i>
        <p>Select an event and create a claim. Atlas will preserve its evidence, classification, and hash.</p>
      </div>
    `;

  document.getElementById("export-all")?.addEventListener("click", exportTrapper);
  lucide.createIcons();
}

async function exportTrapper() {
  const now = new Date().toISOString();
  const sourceMap = new Map();
  state.claims.forEach((claim) => {
    claim.sourceRefs.forEach((source) => {
      const event = state.events.find((item) => item.id === source.eventId);
      if (event) sourceMap.set(event.id, event);
    });
  });
  const sources = [...sourceMap.values()].map((event) => ({
    id: event.id,
    keeperId: "dreamnet-atlas",
    kind: "link",
    title: event.title,
    summary: event.summary,
    url: event.source?.url || null,
    commitSha: null,
    snapshot: null,
    fileName: null,
    mimeType: "application/json",
    contentExcerpt: JSON.stringify(event),
    createdAt: event.observedAt,
  }));
  const payload = {
    atlasClaims: state.claims,
    sourceHashes: sources.map((source) => ({
      id: source.id,
      hash: sourceMap.get(source.id)?.contentHash,
    })),
  };
  const receiptHash = await hashCanonical(payload);
  const bundle = {
    contractVersion: "warper-keeper-trapper/1",
    trapper: {
      id: `trapper-atlas-${crypto.randomUUID()}`,
      title: "DreamNet Atlas intelligence window",
      objective: "Transport evidence-linked Atlas claims for independent review.",
      riskLevel: "medium",
      status: "closed",
      createdAt: now,
      closedAt: now,
    },
    sources,
    receipt: {
      id: `receipt-atlas-${crypto.randomUUID()}`,
      trapperId: "dreamnet-atlas",
      hash: receiptHash,
      payload,
      createdAt: now,
    },
    proofDrop: null,
    exportedAt: now,
    schemaVersion: 1,
    privacyClassification: "public",
    capabilities: ["data:analyze", "proof:generate", "context:expand"],
    permissions: {
      maxContextItems: 250,
      maxSourceBytes: 2000000,
      allowedDomains: [...new Set(sources.map((source) => new URL(source.url).hostname))],
      maxExecutionSeconds: 60,
    },
    expiry: null,
    revocation: null,
  };
  downloadJson(bundle, `dreamnet-atlas-${Date.now()}.trapper.json`);
  toast("Trapper bundle exported");
}

async function generateBriefing() {
  setView("briefing");
  setPanelHeading("EVIDENCE SYNTHESIS", "Generating Brief");
  document.getElementById("panel-content").innerHTML = `
    <div class="loading-state">
      <div class="scanner-line"></div>
      <p>Correlating ${state.filteredEvents.length} source records without promoting narrative to fact</p>
    </div>
  `;

  try {
    const response = await fetch("/api/briefing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events: state.filteredEvents.slice(0, 60) }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Briefing failed");
    state.briefing = payload;
    localStorage.setItem("atlas-latest-briefing", JSON.stringify(payload));
    renderBriefing();
  } catch (error) {
    renderError(error.message);
  }
}

function renderBriefing() {
  setPanelHeading("EVIDENCE SYNTHESIS", "Intelligence Brief");
  const content = document.getElementById("panel-content");
  if (!state.briefing) {
    content.innerHTML = `
      <div class="empty-state">
        <i data-lucide="file-search-2"></i>
        <p>Create a briefing from the current filtered event window. Every finding must point back to evidence IDs.</p>
        <button class="command-button" id="empty-brief-button"><i data-lucide="sparkles"></i>Generate briefing</button>
      </div>
    `;
    document.getElementById("empty-brief-button").addEventListener("click", generateBriefing);
    lucide.createIcons();
    return;
  }

  const { briefing, generatedBy, model, receipt } = state.briefing;
  content.innerHTML = `
    <div class="briefing-hero">
      <div class="eyebrow">${escapeHtml(generatedBy)} ${model ? `/ ${escapeHtml(model)}` : ""}</div>
      <p>${escapeHtml(briefing.bluf)}</p>
    </div>
    <div class="section-block">
      <span class="fact-label">Receipt</span>
      <div class="claim-hash" title="${escapeHtml(receipt?.hash)}">${escapeHtml(receipt?.hash || "Unavailable")}</div>
    </div>
    ${(briefing.findings || [])
      .map(
        (finding) => `
          <article class="finding">
            <span class="class-badge">${escapeHtml(finding.claimClass)} / ${escapeHtml(finding.confidence)}</span>
            <p>${escapeHtml(finding.claim)}</p>
            <div>${finding.evidenceIds.map((id) => `<span class="source-pill">${escapeHtml(id)}</span>`).join("")}</div>
            ${finding.caveats?.length ? `<ul>${finding.caveats.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}
          </article>
        `,
      )
      .join("")}
    ${renderBriefingList("Contradictions", briefing.contradictions)}
    ${renderBriefingList("Missing context", briefing.gaps)}
    ${renderBriefingList("Watch next", briefing.watchNext)}
    ${renderBriefingList("Abstentions", briefing.abstentions)}
  `;
}

function renderBriefingList(title, values = []) {
  if (!values.length) return "";
  return `
    <section class="section-block">
      <h3>${escapeHtml(title)}</h3>
      <ul>${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>
    </section>
  `;
}

function renderError(message) {
  document.getElementById("panel-content").innerHTML = `
    <div class="empty-state">
      <i data-lucide="triangle-alert"></i>
      <p>${escapeHtml(message || "The current source window is unavailable.")}</p>
      <button class="secondary-button" id="retry-button"><i data-lucide="refresh-cw"></i>Retry</button>
    </div>
  `;
  document.getElementById("retry-button")?.addEventListener("click", loadEvents);
  lucide.createIcons();
}

function setupTour() {
  const progress = document.getElementById("tour-progress");
  progress.innerHTML = TOUR.map(() => "<span></span>").join("");
  document.getElementById("tour-back").addEventListener("click", () => {
    if (state.tourStep > 0) {
      state.tourStep -= 1;
      renderTour();
    }
  });
  document.getElementById("tour-next").addEventListener("click", () => {
    if (state.tourStep < TOUR.length - 1) {
      state.tourStep += 1;
      renderTour();
    } else {
      closeTour();
    }
  });
}

function openTour() {
  state.tourStep = 0;
  document.getElementById("tour-overlay").classList.remove("hidden");
  renderTour();
}

function closeTour() {
  localStorage.setItem("atlas-tour-complete", "true");
  document.getElementById("tour-overlay").classList.add("hidden");
}

function renderTour() {
  const step = TOUR[state.tourStep];
  document.getElementById("tour-eyebrow").textContent =
    `STEP ${state.tourStep + 1} OF ${TOUR.length}`;
  document.getElementById("tour-title").textContent = step.title;
  document.getElementById("tour-copy").textContent = step.copy;
  document.getElementById("tour-visual").innerHTML = `<i data-lucide="${step.icon}"></i>`;
  document.querySelectorAll("#tour-progress span").forEach((item, index) => {
    item.classList.toggle("active", index <= state.tourStep);
  });
  document.getElementById("tour-back").disabled = state.tourStep === 0;
  document.getElementById("tour-next").innerHTML =
    state.tourStep === TOUR.length - 1
      ? `Enter Atlas <i data-lucide="arrow-right"></i>`
      : `Next <i data-lucide="arrow-right"></i>`;
  lucide.createIcons();
}

function setPanelHeading(eyebrow, title) {
  document.getElementById("panel-eyebrow").textContent = eyebrow;
  document.getElementById("panel-title").textContent = title;
}

function setSystemStatus(status, label) {
  const dot = document.getElementById("system-dot");
  dot.className = `status-dot ${status}`;
  document.getElementById("system-status").textContent = label;
}

function openMobilePanel() {
  if (window.innerWidth <= 780) {
    document.getElementById("intel-panel").classList.add("mobile-open");
  }
}

function closeMobilePanel() {
  document.getElementById("intel-panel").classList.remove("mobile-open");
}

function updateClaimCount() {
  document.getElementById("claim-count").textContent = String(state.claims.length);
}

function getWatchlist() {
  return readJson("atlas-watchlist", []);
}

function isWatched(id) {
  return getWatchlist().includes(id);
}

function toggleWatch(id) {
  const list = getWatchlist();
  const next = list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
  localStorage.setItem("atlas-watchlist", JSON.stringify(next));
}

function toast(message) {
  const region = document.getElementById("toast-region");
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  region.appendChild(item);
  setTimeout(() => item.remove(), 3200);
}

function emptyFeatureCollection() {
  return { type: "FeatureCollection", features: [] };
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown"
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

function formatRelative(value) {
  const date = new Date(value);
  const delta = Date.now() - date.getTime();
  if (Number.isNaN(delta)) return "unknown";
  const minutes = Math.max(0, Math.round(delta / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function readJson(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttribute(value = "") {
  return escapeHtml(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

async function hashCanonical(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonicalJson(value)),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function downloadJson(value, fileName) {
  const blob = new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

