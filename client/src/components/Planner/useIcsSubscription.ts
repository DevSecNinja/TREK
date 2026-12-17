import type { CalendarFeedUrlResponse } from '@trek/shared';
import { useEffect, useState } from 'react';

// A server that has no APP_URL configured hands back a host-relative path; the
// webcal:// handoff and Google deep link need an absolute URL, so resolve it
// against the current origin as a fallback.
function absolutize(url: string): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/')) return window.location.origin + url;
  return url;
}

// The feeds take days=0 to leave out the all-day summary every day with
// untimed places or notes gets (#2602). The choice lives in the link itself,
// so a calendar keeps what it subscribed to and the token stays one per trip.
function withDayEvents(url: string, dayEvents: boolean): string {
  if (!url || dayEvents) return url;
  return `${url}${url.includes('?') ? '&' : '?'}days=0`;
}

/**
 * Opening reads the token. Creating or changing it always takes an explicit action.
 *
 * `shareable` switches the dialog to the trip's or account's second feed (#3418):
 * its own token behind `share-token`, serving only trip names, stays and flights
 * and trains. It never has day summaries, so its link carries no `days=0`.
 */
export function useIcsSubscription(endpoint: string) {
  const [shareable, setShareable] = useState(false);
  const toggleShareable = () => setShareable((on) => !on);
  const tokenUrl = `${endpoint}/${shareable ? 'share-token' : 'token'}`;
  const [feedUrl, setFeedUrl] = useState<string | null>(null);
  const [loadedTokenUrl, setLoadedTokenUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dayEvents, setDayEvents] = useState(true);
  const toggleDayEvents = () => setDayEvents((on) => !on);

  const httpsUrl = feedUrl ? withDayEvents(absolutize(feedUrl), dayEvents || shareable) : '';
  const webcalUrl = httpsUrl ? httpsUrl.replace(/^https?:\/\//, 'webcal://') : '';

  useEffect(() => {
    let active = true;
    void fetch(tokenUrl, { credentials: 'include' })
      .then(async (res) => (res.ok ? ((await res.json()) as CalendarFeedUrlResponse).feed_url : null))
      .catch(() => null)
      .then((url) => {
        if (!active) return;
        setFeedUrl(url);
        setLoadedTokenUrl(tokenUrl);
      });
    return () => {
      active = false;
    };
  }, [tokenUrl]);

  const mutate = async (method: 'POST' | 'PUT' | 'DELETE') => {
    setBusy(true);
    try {
      const res = await fetch(tokenUrl, { method, credentials: 'include' });
      if (res.ok) {
        const data = (await res.json()) as CalendarFeedUrlResponse;
        setFeedUrl(data.feed_url);
      }
    } catch {
      /* ignore */
    }
    setBusy(false);
  };

  return {
    loading: loadedTokenUrl !== tokenUrl,
    busy,
    feedUrl,
    httpsUrl,
    webcalUrl,
    mutate,
    dayEvents,
    toggleDayEvents,
    shareable,
    toggleShareable,
  };
}
