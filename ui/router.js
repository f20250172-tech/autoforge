// @ts-check
/** Hash routes: `#/runs/run_1?status=failed`. Pure; app.js listens to `hashchange`. */

/** @typedef {{ path: string, segments: string[], query: Record<string, string> }} Location */

/** @param {string} hash `location.hash` @returns {Location} */
export function parseHash(hash) {
  const raw = String(hash ?? '').replace(/^#/, '');
  const [pathPart, ...rest] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean).map(decode);
  const query = Object.fromEntries(new URLSearchParams(rest.join('?')));
  return { path: `/${segments.map(encodeURIComponent).join('/')}`, segments, query };
}

/** A broken percent sequence in a pasted link must not crash the page. @param {string} text */
function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * @template T
 * @param {Array<{ pattern: string, value: T }>} routes patterns such as `/runs/:id`, first match wins
 * @param {Location} location
 * @returns {{ value: T, params: Record<string, string> } | null}
 */
export function matchRoute(routes, location) {
  for (const { pattern, value } of routes) {
    const parts = pattern.split('/').filter(Boolean);
    if (parts.length !== location.segments.length) continue;
    /** @type {Record<string, string>} */
    const params = {};
    const ok = parts.every((part, i) => {
      if (!part.startsWith(':')) return part === location.segments[i];
      params[part.slice(1)] = location.segments[i];
      return true;
    });
    if (ok) return { value, params };
  }
  return null;
}

/**
 * Build a link. Every segment is encoded, so an id can never change the route.
 * @param {string[]} segments @param {Record<string, string | undefined>} [query]
 * @returns {string} `#/runs/run_1?status=failed`
 */
export function href(segments, query = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, v);
  const search = params.toString();
  return `#/${segments.map(encodeURIComponent).join('/')}${search ? `?${search}` : ''}`;
}
