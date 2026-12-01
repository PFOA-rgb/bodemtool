import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

// Configure these variables on the HTTPS host. Use a fine-grained GitHub token
// with Contents write access to one separate private repository.
const {
  PILOT_ORIGIN, PILOT_ACCESS_CODE, PILOT_GITHUB_REPO, PILOT_GITHUB_TOKEN,
  PORT = "3000",
} = process.env;
if (!PILOT_ORIGIN || !/^[0-9a-f]{48,128}$/i.test(PILOT_ACCESS_CODE || "") ||
    !/^[\w.-]+\/[\w.-]+$/.test(PILOT_GITHUB_REPO || "") || !PILOT_GITHUB_TOKEN) {
  throw new Error("Set PILOT_ORIGIN, PILOT_ACCESS_CODE (random hex), PILOT_GITHUB_REPO and PILOT_GITHUB_TOKEN.");
}
const githubUrl = `https://api.github.com/repos/${PILOT_GITHUB_REPO}`;
const fileUrl = `${githubUrl}/contents/bodemtool-testproject.json`;
const githubHeaders = {
  Authorization: `Bearer ${PILOT_GITHUB_TOKEN}`,
  Accept: "application/vnd.github+json",
  "User-Agent": "bodemtool-pilot",
};
const expectedAuth = Buffer.from(`Bearer ${PILOT_ACCESS_CODE}`);
const maxBytes = 256 * 1024;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function pick(value, keys) {
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]));
}

function projectWithoutPhotos(value) {
  if (!isRecord(value?.data) || !isRecord(value.global)) return null;
  const data = {};
  for (let number = 1; number <= 10; number++) {
    const profile = value.data[number];
    if (profile != null && !isRecord(profile)) return null;
    data[number] = profile == null ? null : pick(profile, ["max", "b", "o", "ro", "rs", "meta"]);
  }
  const global = pick(value.global, ["showHeader", "headers", "project", "locatie", "opdrachtgever", "onderzoeker"]);
  return { formatVersion: 2, data, global };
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
  if (request.url !== "/project") return send(404);
  if (request.headers.origin !== PILOT_ORIGIN) return send(403);
  response.setHeader("Access-Control-Allow-Origin", PILOT_ORIGIN);
  response.setHeader("Vary", "Origin");
  if (request.method === "OPTIONS") {
    response.setHeader("Access-Control-Allow-Methods", "GET, PUT");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    return send(204);
  }
  if (request.method !== "GET" && request.method !== "PUT") return send(405);
  const auth = Buffer.from(request.headers.authorization || "");
  if (auth.length !== expectedAuth.length || !timingSafeEqual(auth, expectedAuth)) return send(401);

  const update = request.method === "PUT" ? await readJson(request) : null;
  const project = update && projectWithoutPhotos(update.project);
  if (request.method === "PUT" && (!project || !(update.revision === null ||
      typeof update.revision === "string" && /^[a-f0-9]{40}$/.test(update.revision)))) return send(400);

  // Check visibility before every operation to guard against a misconfigured
  // token or a repository that was made public during the pilot.
  const repository = await githubRequest(githubUrl);
  if (!repository.ok || !(await repository.json()).private) return send(503);
  const existing = await githubRequest(fileUrl);
  if (!existing.ok && existing.status !== 404) return send(502);
  const file = existing.ok ? await existing.json() : null;
  if (request.method === "GET") {
    if (!file) return send(404);
    const saved = projectWithoutPhotos(JSON.parse(Buffer.from(file.content, "base64").toString("utf8")));
    return saved ? send(200, { project: saved, revision: file.sha }) : send(502);
  }

  const revision = file?.sha || null;
  if (revision !== update.revision) return send(409);
  const stored = await githubRequest(fileUrl, "PUT", {
    message: "Bewaar Bodemtool-testproject",
    content: Buffer.from(JSON.stringify(project), "utf8").toString("base64"),
    ...(revision ? { sha: revision } : {}),
  });
  if (stored.status === 409 || stored.status === 422) return send(409);
  if (!stored.ok) return send(502);
  return send(200, { revision: (await stored.json()).content.sha });
}

createServer((request, response) => {
  handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(502, { "Cache-Control": "no-store" });
    response.end();
  });
}).listen(Number(PORT));
