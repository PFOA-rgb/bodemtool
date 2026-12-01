import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

// Configure these variables on the HTTPS host. Use a fine-grained GitHub token
// with Contents write access to one separate private repository.
const {
  PILOT_ORIGIN, PILOT_GITHUB_REPO, PILOT_GITHUB_TOKEN,
  PORT = "3000",
} = process.env;
if (!PILOT_ORIGIN || !/^[\w.-]+\/[\w.-]+$/.test(PILOT_GITHUB_REPO || "") || !PILOT_GITHUB_TOKEN) {
  throw new Error("Set PILOT_ORIGIN, PILOT_GITHUB_REPO and PILOT_GITHUB_TOKEN.");
}
const githubUrl = `https://api.github.com/repos/${PILOT_GITHUB_REPO}`;
const contentsUrl = `${githubUrl}/contents`;
const githubHeaders = {
  Authorization: `Bearer ${PILOT_GITHUB_TOKEN}`,
  Accept: "application/vnd.github+json",
  "User-Agent": "bodemtool-pilot",
};
const maxBytes = 256 * 1024;
const maxProjects = 25;
const projectIdPattern = /^[A-Za-z0-9_-]{1,60}~[a-f0-9]{12}$/;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function pick(value, keys) {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
}

function projectWithoutPhotos(value) {
  if (!isRecord(value?.data) || !isRecord(value.global)) return null;
  const data = {};
  for (let number = 1; number <= 10; number++) {
    const profile = value.data[number];
    if (profile == null) {
      data[number] = null;
      continue;
    }
    if (!isRecord(profile)) return null;
    const clean = textFields(pick(profile, ["max"]));
    for (const key of ["b", "o", "ro", "rs"]) {
      const layers = profile[key] ?? [];
      if (!Array.isArray(layers) || !layers.every(isRecord)) return null;
      clean[key] = layers.map((layer) => {
        const fields = textFields(layer);
        if (key === "ro" || key === "rs") fields.pts = rootPositions(layer.pts);
        return fields;
      });
    }
    clean.meta = textFields(profile.meta);
    data[number] = clean;
  }
  const global = textFields(pick(value.global, ["showHeader", "project", "locatie", "opdrachtgever", "onderzoeker"]));
  global.headers = textFields(pick(isRecord(value.global.headers) ? value.global.headers : {}, ["fysisch", "beworteling"]));
  return { formatVersion: 2, data, global };
}

function textFields(value) {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(
    ([key, field]) => key !== "photos" && ["string", "number", "boolean"].includes(typeof field),
  ).map(([key, field]) => [key, typeof field === "string" ? safeProjectText(field) : field]));
}

// The existing profile renderer inserts values in HTML. Neutralize markup and
// character references in public input before it reaches that renderer.
function safeProjectText(value) {
  return value.replace(/&(?=[#A-Za-z])/g, "＆").replaceAll('"', "”")
    .replaceAll("'", "’").replace(/<(?=[A-Za-z!/?])/g, "‹");
}

function rootPositions(value) {
  try {
    const points = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(points)) return "[]";
    return JSON.stringify(points.filter(
      (point) => Number.isFinite(point?.x) && Number.isFinite(point?.y),
    ).map(({ x, y }) => ({ x, y })));
  } catch {
    return "[]";
  }
}

function makeProjectId(name) {
  const slug = name.normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return `${slug || "Testproject"}~${randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

async function listProjects() {
  const result = await githubRequest(contentsUrl);
  if (!result.ok) throw new Error("Projectlijst ophalen mislukt.");
  return (await result.json()).flatMap((file) => {
    const id = /^proef-(.+)\.json$/.exec(file.name)?.[1];
    if (file.type !== "file" || !id || !projectIdPattern.test(id)) return [];
    return [{ id, name: id.split("~")[0].replaceAll("_", " ") }];
  });
}

async function githubRequest(url, method = "GET", body) {
  return fetch(url, {
    method,
    headers: body ? { ...githubHeaders, "Content-Type": "application/json" } : githubHeaders,
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
}

async function readJson(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

async function handle(request, response) {
  const send = (status, data) => {
    response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(data === undefined ? undefined : JSON.stringify(data));
  };
  const url = new URL(request.url, "http://localhost");
  if (url.pathname !== "/project") return send(404);
  if (request.headers.origin !== PILOT_ORIGIN) return send(403);
  response.setHeader("Access-Control-Allow-Origin", PILOT_ORIGIN);
  response.setHeader("Vary", "Origin");
  if (request.method === "OPTIONS") {
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return send(204);
  }
  if (!["GET", "POST", "PUT"].includes(request.method)) return send(405);
  const id = url.searchParams.get("id");
  if (id !== null && !projectIdPattern.test(id)) return send(400);
  if ((request.method === "PUT" && !id) || (request.method === "POST" && id)) return send(400);
  if (request.method !== "GET" &&
      request.headers["content-type"]?.split(";")[0].trim() !== "application/json") return send(415);
  const update = request.method === "GET" ? null : await readJson(request);
  const project = update && projectWithoutPhotos(update.project);
  if (request.method !== "GET" && !project) return send(400);
  if (request.method === "PUT" &&
      (typeof update.revision !== "string" || !/^[a-f0-9]{40}$/.test(update.revision))) return send(400);

  // Check visibility before every operation to guard against a misconfigured
  // token or a repository that was made public during the pilot.
  const repository = await githubRequest(githubUrl);
  if (!repository.ok || !(await repository.json()).private) return send(503);
  if (request.method === "GET" && !id) return send(200, { projects: await listProjects() });
  if (request.method === "POST") {
    const name = typeof update.name === "string" ? update.name.trim() : "";
    if (!name || name.length > 60) return send(400);
    if ((await listProjects()).length >= maxProjects) return send(429);
    const newId = makeProjectId(name);
    project.global.project = safeProjectText(name);
    return await storeProject(newId, project, null, send);
  }

  const existing = await githubRequest(`${contentsUrl}/proef-${id}.json`);
  if (existing.status === 404) return send(404);
  if (!existing.ok) return send(502);
  const file = await existing.json();
  if (request.method === "GET") {
    const saved = projectWithoutPhotos(JSON.parse(Buffer.from(file.content, "base64").toString("utf8")));
    return saved ? send(200, { project: saved, revision: file.sha }) : send(502);
  }

  if (file.sha !== update.revision) return send(409);
  return await storeProject(id, project, file.sha, send);
}

async function storeProject(id, project, revision, send) {
  const stored = await githubRequest(`${contentsUrl}/proef-${id}.json`, "PUT", {
    message: "Bewaar Bodemtool-testproject",
    content: Buffer.from(JSON.stringify(project), "utf8").toString("base64"),
    ...(revision ? { sha: revision } : {}),
  });
  if (stored.status === 409 || stored.status === 422) return send(409);
  if (!stored.ok) return send(502);
  return send(revision ? 200 : 201, { id, revision: (await stored.json()).content.sha });
}

createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(502, { "Cache-Control": "no-store" });
    response.end();
  });
}).listen(Number(PORT));
