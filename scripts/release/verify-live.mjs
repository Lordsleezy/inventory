#!/usr/bin/env node
const ADMIN_BUILD_URL = "https://admin.openboxindustries.com/build.json";

/** Read the admin build marker without requiring a specific SHA. */
export async function readAdminBuild() {
  let res;
  try {
    res = await fetch(ADMIN_BUILD_URL, { cache: "no-store", headers: { Accept: "application/json" } });
  } catch (err) {
    throw new Error(`Could not reach admin build.json: ${err?.message || err}`);
  }
  if (!res.ok) {
    throw new Error(`admin build.json returned ${res.status} (expected 200 after deploy)`);
  }
  const body = await res.json();
  return { url: ADMIN_BUILD_URL, sha: String(body.sha || ""), builtAt: body.builtAt || "" };
}

/** Fetch admin build.json and require it matches the release SHA. */
export async function verifyAdminLive(sha) {
  const short = sha.slice(0, 7);
  const live = await readAdminBuild();
  const liveSha = live.sha;
  if (!liveSha.startsWith(short) && !sha.startsWith(liveSha.slice(0, 7))) {
    throw new Error(`admin live build ${liveSha.slice(0, 7)} does not match release ${short}`);
  }
  return live;
}
