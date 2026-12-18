// Remembers each chat's current search, keyed by the OpenClaw session, and the
// last cards it was shown (so "more like the second one" can be resolved).
// Anything not touched for 24 hours is forgotten.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ResolvedFilters } from "./filters.ts";

export const SEARCH_EXPIRY_MS = 24 * 60 * 60 * 1000;

export type SavedSearch = { filters: ResolvedFilters; updatedAt: number };

/** One card shown to the user: the number printed on it and its listing. */
export type ShownListing = {
  n: number;
  listingId: string;
  /** Set on cards a filter search listed: which search (see searchKey), so a number past them can be looked up in it. */
  search?: string;
};

export interface SearchStore {
  get(sessionKey: string): SavedSearch | undefined;
  save(sessionKey: string, filters: ResolvedFilters): void;
  /** Clears the search and the cards shown. */
  clear(sessionKey: string): void;
  /** Replaces the chat's last cards shown. */
  saveShown(sessionKey: string, shown: ShownListing[]): void;
  /** The chat's last cards shown; empty when none or older than 24 hours. */
  getShown(sessionKey: string): ShownListing[];
}

const expired = (updatedAt: number, now: number) => now - updatedAt > SEARCH_EXPIRY_MS;

/** In-process store for tests. */
export function createMemoryStore(now: () => number = Date.now): SearchStore {
  const searches = new Map<string, SavedSearch>();
  const shownCards = new Map<string, { shown: ShownListing[]; updatedAt: number }>();
  return {
    get(sessionKey) {
      const saved = searches.get(sessionKey);
      if (saved && expired(saved.updatedAt, now())) {
        searches.delete(sessionKey);
        return undefined;
      }
      return saved && structuredClone(saved);
    },
    save(sessionKey, filters) {
      searches.set(sessionKey, { filters: structuredClone(filters), updatedAt: now() });
    },
    clear(sessionKey) {
      searches.delete(sessionKey);
      shownCards.delete(sessionKey);
    },
    saveShown(sessionKey, shown) {
      shownCards.set(sessionKey, { shown: structuredClone(shown), updatedAt: now() });
    },
    getShown(sessionKey) {
      const saved = shownCards.get(sessionKey);
      if (!saved || expired(saved.updatedAt, now())) return [];
      return structuredClone(saved.shown);
    },
  };
}

/** Store backed by a SQLite file, so searches survive gateway restarts. */
export function createSqliteStore(path: string, now: () => number = Date.now): SearchStore {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE IF NOT EXISTS searches (session_key TEXT PRIMARY KEY, filters_json TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS shown_listings (session_key TEXT PRIMARY KEY, shown_json TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  );
  const select = db.prepare("SELECT filters_json, updated_at FROM searches WHERE session_key = ?");
  const upsert = db.prepare(
    "INSERT INTO searches (session_key, filters_json, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(session_key) DO UPDATE SET filters_json = excluded.filters_json, updated_at = excluded.updated_at",
  );
  const remove = db.prepare("DELETE FROM searches WHERE session_key = ?");
  const selectShown = db.prepare("SELECT shown_json, updated_at FROM shown_listings WHERE session_key = ?");
  const upsertShown = db.prepare(
    "INSERT INTO shown_listings (session_key, shown_json, updated_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(session_key) DO UPDATE SET shown_json = excluded.shown_json, updated_at = excluded.updated_at",
  );
  const removeShown = db.prepare("DELETE FROM shown_listings WHERE session_key = ?");
  return {
    get(sessionKey) {
      const row = select.get(sessionKey) as { filters_json: string; updated_at: number } | undefined;
      if (!row) return undefined;
      const saved = { filters: JSON.parse(row.filters_json) as ResolvedFilters, updatedAt: Number(row.updated_at) };
      if (expired(saved.updatedAt, now())) {
        remove.run(sessionKey);
        return undefined;
      }
      return saved;
    },
    save(sessionKey, filters) {
      upsert.run(sessionKey, JSON.stringify(filters), now());
    },
    clear(sessionKey) {
      remove.run(sessionKey);
      removeShown.run(sessionKey);
    },
    saveShown(sessionKey, shown) {
      upsertShown.run(sessionKey, JSON.stringify(shown), now());
    },
    getShown(sessionKey) {
      const row = selectShown.get(sessionKey) as { shown_json: string; updated_at: number } | undefined;
      if (!row) return [];
      if (expired(Number(row.updated_at), now())) {
        removeShown.run(sessionKey);
        return [];
      }
      return JSON.parse(row.shown_json) as ShownListing[];
    },
  };
}
