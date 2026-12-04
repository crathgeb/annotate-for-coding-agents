// What a content script may ask the background worker to call on the server for it. A content script
// runs beside pages we don't control, so it gets the drawing tools' calls and nothing else, and only for
// pages on its own tab's site. An ES module, used by background.js and the tests.

import { originOf } from './servers.js';

/** The API calls the drawing tools make: [method, path pattern]. Anything else from a content script is refused. */
export const CONTENT_API = [
  ['GET', /^\/api\/project$/],
  ['GET', /^\/api\/page\?url=[^&]*$/],
  ['PUT', /^\/api\/page$/],
  ['POST', /^\/api\/chat$/],
  ['POST', /^\/api\/chat\/stop$/],
  ['POST', /^\/api\/forms\/m_[a-z0-9]+$/],
  ['POST', /^\/api\/jobs\/j_[a-z0-9]+\/(undo|followup)$/],
  ['POST', /^\/api\/notes\/n_[a-z0-9]+\/(archive|unarchive|delete)$/],
];

/** Why a content script's call is refused, or null. It may only name pages on its own tab's site. */
export function contentRefusal(msg, origin) {
  if (!CONTENT_API.some(([m, re]) => m === msg.method && re.test(msg.path || ''))) return 'not allowed from the page';
  const query = /\?url=([^&]*)$/.exec(msg.path)?.[1];
  try {
    const urls = [query !== undefined ? decodeURIComponent(query) : null, msg.body?.url].filter((u) => u != null);
    if (urls.some((u) => originOf(u) !== origin)) return 'another site';
  } catch {
    return 'bad address';
  }
  return null;
}
