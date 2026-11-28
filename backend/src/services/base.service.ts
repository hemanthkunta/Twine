import { db } from '../db/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { getLogger } from '../services/logger.service.js';

const logger = getLogger();

/**
 * Base service class providing common database operations and error handling.
 * Services can extend this class or use these static methods to avoid repetitive code.
 */
export class BaseService {
  /**
   * Execute a query that returns multiple rows.
   * @param sql SQL query string
   * @param params Query parameters (omit for queries without placeholders)
   * @returns Array of results
   */
  static query<U = unknown>(sql: string, params: unknown[] = []): U[] {
    try {
      const stmt = db.prepare(sql);
      return stmt.all(...params) as U[];
    } catch (error) {
      logger.error({
        msg: 'Database query failed:',
        sql,
        params,
        err: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  /**
   * Execute a query whose `IN (...)` list may be too long for SQLite's
   * bound-parameter limit.
   *
   * The list is split into chunks, each chunk is executed separately, and the
   * rows of every chunk are concatenated. `sql` must contain the placeholder
   * `{{IN}}`, which is replaced with the generated placeholder list. Any
   * parameters bound before the IN list are given in `prefixParams` and must
   * appear first in the SQL.
   */
  static queryIn<U = unknown>(
    sql: string,
    values: unknown[],
    prefixParams: unknown[] = []
  ): U[] {
    const CHUNK_SIZE = 400;
    if (values.length === 0) return [];

    const result: U[] = [];
    for (let i = 0; i < values.length; i += CHUNK_SIZE) {
      const chunk = values.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(',');
      result.push(
        ...this.query<U>(sql.replace('{{IN}}', placeholders), [...prefixParams, ...chunk])
      );
    }
    return result;
  }

  /**
   * Execute a query that returns a single row.
   * @param sql SQL query string
   * @param params Query parameters (omit for queries without placeholders)
   * @returns Single result or null
   */
  static queryOne<U = unknown>(sql: string, params: unknown[] = []): U | null {
    try {
      const stmt = db.prepare(sql);
      const result = stmt.get(...params);
      return result ? (result as U) : null;
    } catch (error) {
      logger.error({
        msg: 'Database queryOne failed:',
        sql,
        params,
        err: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  /**
   * Execute a modification query (INSERT, UPDATE, DELETE).
   * @param sql SQL query string
   * @param params Query parameters
   * @returns Object with changes count
   */
  static execute(sql: string, params: unknown[]): { changes: number } {
    try {
      const stmt = db.prepare(sql);
      const result = stmt.run(...params);
      return { changes: result.changes };
    } catch (error) {
      logger.error({
        msg: 'Database execute failed:',
        sql,
        params,
        err: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  /**
   * Get the last inserted row ID from the previous operation.
   * Note: This should be called immediately after an INSERT operation.
   * @returns Last inserted row ID
   */
  static lastInsertRowid(): number {
    try {
      // This is a SQLite-specific function
      const result = db.prepare('SELECT last_insert_rowid() as lastInsertRowid').get();
      if (result && typeof result === 'object' && 'lastInsertRowid' in result) {
        return result.lastInsertRowid as number;
      }
      throw new Error('Failed to get last insert rowid');
    } catch (error) {
      logger.error({
        msg: 'Database lastInsertRowid failed:',
        err: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  /**
   * Execute a function within a database transaction.
   * Uses the pooled database's transaction method.
   *
   * Pass `immediate = true` for read-then-write patterns that must be atomic
   * (see `PooledDatabase.transaction`): the write lock is taken up front, so a
   * concurrent writer waits instead of hitting SQLite's non-retryable
   * "stale snapshot" upgrade error.
   *
   * @param fn Function to execute within the transaction (receives connection)
   * @param immediate Use `BEGIN IMMEDIATE`
   * @returns The return value of the function
   */
  static transaction<T>(fn: (conn: DatabaseSync) => T, immediate = false): T {
    return db.transaction(fn, immediate);
  }
}