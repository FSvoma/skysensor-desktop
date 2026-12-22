"use strict";

/**
 * Shared HTTPS-only API client for SkySensor Desktop.
 * Beta strictly forbids LAN mDNS / direct Ethernet / plain HTTP targets.
 */
const DEFAULT_BASE_URL = "https://skysensor.me";

function validateBaseUrl(raw) {
  const input = String(raw || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error(`Invalid SkySensor URL: ${input}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS SkySensor endpoints are allowed in Beta.");
  }
  if (/\.local$/i.test(parsed.hostname) || parsed.hostname === "192.168.50.2") {
    throw new Error("Local mDNS / direct Ethernet endpoints are disabled in Beta.");
  }
  return parsed.origin;
}

class SkyApiClient {
  constructor({ baseUrl = DEFAULT_BASE_URL, getToken = async () => null } = {}) {
    this.baseUrl = validateBaseUrl(baseUrl);
    this.getToken = getToken;
  }

  setBaseUrl(nextUrl) {
    this.baseUrl = validateBaseUrl(nextUrl);
    return this.baseUrl;
  }

  async request(apiPath, { method = "GET", body = null, timeoutMs = 10000 } = {}) {
    if (!String(apiPath || "").startsWith("/")) {
      throw new Error("API path must start with '/'.");
    }
    const token = await this.getToken();
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== null) headers["Content-Type"] = "application/json";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${apiPath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      if (!res.ok) {
        const msg = (data && (data.error || data.detail || data.message)) || `HTTP ${res.status}`;
        const err = new Error(String(msg));
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
}

module.exports = { DEFAULT_BASE_URL, validateBaseUrl, SkyApiClient };
