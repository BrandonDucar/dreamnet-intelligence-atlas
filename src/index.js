const USGS_URL =
  "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";
const EONET_URL =
  "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type",
  "x-content-type-options": "nosniff",
};

const CLAIM_CLASSES = new Set([
  "OBSERVED",
  "DERIVED",
  "ESTIMATED",
  "HYPOTHESIZED",
  "CONFIRMED",
  "MEASURED",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    if (url.pathname === "/api/health" && request.method === "GET") {
      return json({
        status: "operational",
        product: "DreamNet Atlas",
        version: "0.1.0",
        ai: {
          configured: Boolean(env.GEMINI_API_KEY),
          model: env.GEMINI_MODEL || "gemini-3.6-flash",
          authority: false,
        },
        timestamp: new Date().toISOString(),
      });
    }

    if (url.pathname === "/api/events" && request.method === "GET") {
      return handleEvents();
    }

    if (url.pathname === "/api/briefing" && request.method === "POST") {
      return handleBriefing(request, env);
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "Not found", code: "NOT_FOUND" }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleEvents() {
  const observedAt = new Date().toISOString();
  const settled = await Promise.allSettled([
    fetchJson(USGS_URL, 120),
    fetchJson(EONET_URL, 300),
  ]);

  const events = [];
  const sourceReceipts = [];
  const errors = [];

  if (settled[0].status === "fulfilled") {
    const normalized = normalizeUsgs(settled[0].value, observedAt);
    events.push(...normalized);
    sourceReceipts.push(
      await sourceReceipt("usgs", USGS_URL, normalized.length, observedAt),
    );
  } else {
    errors.push({ source: "usgs", error: "Source unavailable" });
  }

  if (settled[1].status === "fulfilled") {
    const normalized = normalizeEonet(settled[1].value, observedAt);
    events.push(...normalized);
    sourceReceipts.push(
      await sourceReceipt("nasa-eonet", EONET_URL, normalized.length, observedAt),
    );
  } else {
    errors.push({ source: "nasa-eonet", error: "Source unavailable" });
  }

  const hashedEvents = await Promise.all(
    events.map(async (event) => ({
      ...event,
      contentHash: await sha256(canonicalJson(event)),
    })),
  );

  hashedEvents.sort(
    (a, b) =>
      Date.parse(b.sourceTimestamp || b.observedAt) -
      Date.parse(a.sourceTimestamp || a.observedAt),
  );

  return json(
    {
      contractVersion: "dreamnet-atlas-events/1",
      status:
        errors.length === 0
          ? "complete"
          : hashedEvents.length
            ? "partial"
            : "blocked",
      events: hashedEvents,
      sourceReceipts,
      errors,
      generatedAt: observedAt,
    },
    hashedEvents.length ? 200 : 503,
    { "cache-control": "public, max-age=60, s-maxage=120" },
  );
}

async function handleBriefing(request, env) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 200_000) {
    return json({ error: "Payload too large", code: "PAYLOAD_TOO_LARGE" }, 413);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON", code: "INVALID_JSON" }, 400);
  }

  const rawEvents = Array.isArray(body.events) ? body.events.slice(0, 60) : [];
  if (!rawEvents.length) {
    return json({ error: "At least one event is required", code: "NO_EVENTS" }, 400);
  }

  const events = rawEvents.map(sanitizeEvent).filter(Boolean);
  if (!events.length) {
    return json({ error: "No valid events supplied", code: "INVALID_EVENTS" }, 400);
  }

  const inputHash = await sha256(canonicalJson(events));
  const generatedAt = new Date().toISOString();
  let result;
  let generatedBy = "deterministic";
  let model = null;

  if (env.GEMINI_API_KEY) {
    model = env.GEMINI_MODEL || "gemini-3.6-flash";
    try {
      result = await generateGeminiBriefing(events, env.GEMINI_API_KEY, model);
      generatedBy = "gemini";
    } catch (error) {
      console.error("Gemini briefing failed", error);
    }
  }

  if (!result) {
    result = deterministicBriefing(events);
  }

  const receiptPayload = {
    inputHash,
    generatedAt,
    generatedBy,
    model,
    evidenceIds: events.map((event) => event.id),
    output: result,
  };

  return json(
    {
      contractVersion: "dreamnet-atlas-briefing/1",
      briefing: result,
      generatedBy,
      model,
      authority: false,
      receipt: {
        id: `atlas-briefing-${crypto.randomUUID()}`,
        hash: await sha256(canonicalJson(receiptPayload)),
        payload: receiptPayload,
        createdAt: generatedAt,
      },
    },
    200,
    { "cache-control": "no-store" },
  );
}

async function generateGeminiBriefing(events, apiKey, model) {
  const prompt = [
    "You are DreamNet Atlas, an evidence-bound open-source intelligence analyst.",
    "Use only the supplied event records. Do not invent coordinates, causal links, motives, forecasts, or source facts.",
    "Distinguish correlation from causation. Explicitly identify missing context and abstain when evidence is insufficient.",
    "Return JSON with this exact shape:",
    '{"bluf":"string","findings":[{"claim":"string","evidenceIds":["string"],"claimClass":"OBSERVED|DERIVED|HYPOTHESIZED","confidence":"HIGH|MODERATE|LOW","caveats":["string"]}],"contradictions":["string"],"gaps":["string"],"watchNext":["string"],"abstentions":["string"]}',
    `EVENTS:\n${JSON.stringify(events)}`,
  ].join("\n\n");

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`Gemini returned HTTP ${response.status}`);
  }

  const payload = await response.json();
  const text = payload.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned no briefing");

  const parsed = JSON.parse(text);
  parsed.findings = Array.isArray(parsed.findings)
    ? parsed.findings
        .slice(0, 8)
        .map((finding) => ({
          claim: cleanText(finding.claim, 600),
          evidenceIds: Array.isArray(finding.evidenceIds)
            ? finding.evidenceIds
                .filter((id) => events.some((event) => event.id === id))
                .slice(0, 12)
            : [],
          claimClass: CLAIM_CLASSES.has(finding.claimClass)
            ? finding.claimClass
            : "HYPOTHESIZED",
          confidence: ["HIGH", "MODERATE", "LOW"].includes(finding.confidence)
            ? finding.confidence
            : "LOW",
          caveats: cleanList(finding.caveats, 6, 300),
        }))
        .filter((finding) => finding.claim && finding.evidenceIds.length)
    : [];

  return {
    bluf: cleanText(parsed.bluf, 800),
    findings: parsed.findings,
    contradictions: cleanList(parsed.contradictions, 8, 400),
    gaps: cleanList(parsed.gaps, 8, 400),
    watchNext: cleanList(parsed.watchNext, 8, 400),
    abstentions: cleanList(parsed.abstentions, 8, 400),
  };
}

function deterministicBriefing(events) {
  const groups = Object.groupBy
    ? Object.groupBy(events, (event) => event.category)
    : events.reduce((acc, event) => {
        (acc[event.category] ||= []).push(event);
        return acc;
      }, {});
  const categories = Object.entries(groups)
    .sort((a, b) => b[1].length - a[1].length)
    .map(([name, items]) => `${items.length} ${name}`)
    .join(", ");
  const latest = [...events]
    .sort(
      (a, b) =>
        Date.parse(b.sourceTimestamp || b.observedAt) -
        Date.parse(a.sourceTimestamp || a.observedAt),
    )
    .slice(0, 5);

  return {
    bluf: `${events.length} source-reported events are in the current evidence window: ${categories}. No causal relationship has been established between them.`,
    findings: latest.map((event) => ({
      claim: event.title,
      evidenceIds: [event.id],
      claimClass: "OBSERVED",
      confidence: "MODERATE",
      caveats: [
        "Source-reported event; not independently verified by DreamNet.",
      ],
    })),
    contradictions: [],
    gaps: [
      "Independent corroboration has not yet been collected.",
      "Source coverage is limited to the enabled public adapters.",
    ],
    watchNext: [
      "Collect follow-up source updates.",
      "Check whether event status or geometry changes.",
    ],
    abstentions: [
      "No causal, military, emergency, or investment recommendation is made.",
    ],
  };
}

function normalizeUsgs(payload, observedAt) {
  return (payload.features || []).slice(0, 150).map((feature) => {
    const [lng, lat, depthKm] = feature.geometry?.coordinates || [];
    const magnitude = Number(feature.properties?.mag || 0);
    return {
      id: `usgs:${feature.id}`,
      title: `M${magnitude.toFixed(1)} earthquake - ${feature.properties?.place || "Unknown location"}`,
      summary: `USGS reported an earthquake at approximately ${Number(depthKm || 0).toFixed(1)} km depth.`,
      category: "seismic",
      severity:
        magnitude >= 7 ? "critical" : magnitude >= 6 ? "high" : "elevated",
      coordinates: [Number(lng), Number(lat)],
      geometryType: "Point",
      sourceTimestamp: new Date(feature.properties?.time || Date.now()).toISOString(),
      observedAt,
      evidenceClass: "OBSERVED",
      verificationStatus: "source-reported",
      confidence: null,
      confidenceBasis: "not-calibrated",
      source: {
        provider: "USGS",
        feed: "Earthquake Hazards Program",
        url: feature.properties?.url || USGS_URL,
        rawFeedUrl: USGS_URL,
      },
      attributes: {
        magnitude,
        depthKm: Number(depthKm || 0),
        tsunamiFlag: Boolean(feature.properties?.tsunami),
        alert: feature.properties?.alert || null,
      },
      lineage: ["USGS source record", "DreamNet Atlas normalization"],
    };
  });
}

function normalizeEonet(payload, observedAt) {
  return (payload.events || [])
    .map((event) => {
      const geometry = event.geometry?.at(-1);
      if (!geometry || geometry.type !== "Point") return null;
      const category = mapEonetCategory(event.categories?.[0]?.id);
      return {
        id: `eonet:${event.id}`,
        title: cleanText(event.title, 300),
        summary:
          cleanText(event.description, 700) ||
          `NASA EONET lists this as an active ${category} event.`,
        category,
        severity: "elevated",
        coordinates: geometry.coordinates.map(Number),
        geometryType: "Point",
        sourceTimestamp: geometry.date || event.closed || observedAt,
        observedAt,
        evidenceClass: "OBSERVED",
        verificationStatus: "source-reported",
        confidence: null,
        confidenceBasis: "not-calibrated",
        source: {
          provider: "NASA",
          feed: "EONET",
          url: event.sources?.[0]?.url || event.link || EONET_URL,
          rawFeedUrl: EONET_URL,
        },
        attributes: {
          eonetCategory: event.categories?.[0]?.title || "Unknown",
          magnitudeValue: geometry.magnitudeValue || null,
          magnitudeUnit: geometry.magnitudeUnit || null,
        },
        lineage: ["NASA EONET source record", "DreamNet Atlas normalization"],
      };
    })
    .filter(Boolean)
    .slice(0, 100);
}

function mapEonetCategory(category = "") {
  const value = category.toLowerCase();
  if (value.includes("wildfire")) return "wildfire";
  if (value.includes("storm")) return "storm";
  if (value.includes("volcano")) return "volcano";
  if (value.includes("flood")) return "flood";
  if (value.includes("ice")) return "ice";
  return "environment";
}

function sanitizeEvent(event) {
  if (!event || typeof event !== "object" || !event.id || !event.title) return null;
  return {
    id: cleanText(event.id, 200),
    title: cleanText(event.title, 400),
    summary: cleanText(event.summary, 900),
    category: cleanText(event.category, 80),
    severity: cleanText(event.severity, 40),
    sourceTimestamp: cleanText(event.sourceTimestamp, 80),
    observedAt: cleanText(event.observedAt, 80),
    evidenceClass: CLAIM_CLASSES.has(event.evidenceClass)
      ? event.evidenceClass
      : "OBSERVED",
    verificationStatus: cleanText(event.verificationStatus, 80),
    contentHash: cleanText(event.contentHash, 128),
    source: {
      provider: cleanText(event.source?.provider, 120),
      feed: cleanText(event.source?.feed, 120),
      url: safeHttpUrl(event.source?.url),
    },
  };
}

function cleanText(value, maxLength) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLength)
    : "";
}

function cleanList(value, maxItems, maxLength) {
  return Array.isArray(value)
    ? value.map((item) => cleanText(item, maxLength)).filter(Boolean).slice(0, maxItems)
    : [];
}

function safeHttpUrl(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

async function fetchJson(url, cacheTtl) {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "DreamNet-Atlas/0.1" },
    cf: { cacheEverything: true, cacheTtl },
  });
  if (!response.ok) throw new Error(`Source returned ${response.status}`);
  return response.json();
}

async function sourceReceipt(provider, url, eventCount, observedAt) {
  const payload = { provider, url, eventCount, observedAt };
  return {
    id: `source-${provider}-${observedAt}`,
    hash: await sha256(canonicalJson(payload)),
    payload,
  };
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

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function json(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

