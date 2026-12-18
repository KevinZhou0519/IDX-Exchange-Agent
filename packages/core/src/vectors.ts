// Vectors in a local SQLite file (outside the repo: they are derived from
// licensed MLS data and program documents). Listings and knowledge pieces sit in
// two tables of one file. A store only sees rows of its own table, model and
// size, so vectors from two models are never compared with each other.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type StoredVector = { id: string; hash: string; vector: Float32Array };

export interface VectorStore {
  /** ID → hash of the text it was embedded from. */
  hashes(): Map<string, string>;
  /** Adds or replaces vectors, all or none. */
  put(rows: StoredVector[]): void;
  remove(ids: string[]): void;
  /** Every vector in one array, `dimensions` numbers per listing, in `ids` order. */
  load(): { ids: string[]; matrix: Float32Array };
  close(): void;
}

const toBlob = (vector: Float32Array) => new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);

function inTransaction(db: DatabaseSync, work: () => void) {
  db.exec("BEGIN");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export type VectorTable = "listing_embeddings" | "knowledge_embeddings";
const KEY: Record<VectorTable, string> = { listing_embeddings: "listing_id", knowledge_embeddings: "chunk_id" };

export function createVectorStore(path: string, model: string, dimensions: number, table: VectorTable = "listing_embeddings"): VectorStore {
  const key = KEY[table];
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(
    `CREATE TABLE IF NOT EXISTS ${table} (` +
      `${key} TEXT PRIMARY KEY, text_hash TEXT NOT NULL, model TEXT NOT NULL, ` +
      "dimensions INTEGER NOT NULL, vector BLOB NOT NULL, embedded_at INTEGER NOT NULL)",
  );
  const mine = "model = ? AND dimensions = ?";
  const selectHashes = db.prepare(`SELECT ${key} AS id, text_hash FROM ${table} WHERE ${mine}`);
  const count = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${mine}`);
  const selectVectors = db.prepare(`SELECT ${key} AS id, vector FROM ${table} WHERE ${mine} ORDER BY ${key}`);
  const upsert = db.prepare(
    `INSERT INTO ${table} (${key}, text_hash, model, dimensions, vector, embedded_at) VALUES (?, ?, ?, ?, ?, ?) ` +
      `ON CONFLICT(${key}) DO UPDATE SET text_hash = excluded.text_hash, model = excluded.model, ` +
      "dimensions = excluded.dimensions, vector = excluded.vector, embedded_at = excluded.embedded_at",
  );
  const deleteOne = db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`);

  return {
    hashes() {
      const rows = selectHashes.all(model, dimensions) as { id: string; text_hash: string }[];
      return new Map(rows.map((row) => [row.id, row.text_hash]));
    },
    put(rows) {
      const wrong = rows.find((row) => row.vector.length !== dimensions);
      if (wrong) throw new Error(`Vector for ${wrong.id} has size ${wrong.vector.length}, expected ${dimensions}.`);
      const now = Date.now();
      inTransaction(db, () => {
        for (const row of rows) upsert.run(row.id, row.hash, model, dimensions, toBlob(row.vector), now);
      });
    },
    remove(ids) {
      inTransaction(db, () => {
        for (const id of ids) deleteOne.run(id);
      });
    },
    load() {
      const total = Number((count.get(model, dimensions) as { n: number }).n);
      const ids: string[] = [];
      const matrix = new Float32Array(total * dimensions);
      for (const row of selectVectors.iterate(model, dimensions) as Iterable<{ id: string; vector: Uint8Array }>) {
        // Copy the bytes first: a BLOB's buffer is not guaranteed to be 4-byte aligned.
        const bytes = row.vector.slice();
        matrix.set(new Float32Array(bytes.buffer, 0, dimensions), ids.length * dimensions);
        ids.push(row.id);
      }
      return { ids, matrix };
    },
    close() {
      db.close();
    },
  };
}
