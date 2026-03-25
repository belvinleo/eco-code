"""
backend/app/db.py — SQLite persistence layer for Eco-Code.
Uses Python's built-in sqlite3 only (no ORM).
Database file: backend/eco_code.db (auto-created on first import).
"""

import sqlite3
import os
import time

# Place the DB file one level above the app/ package, in backend/
_DB_PATH = os.path.join(os.path.dirname(__file__), "..", "eco_code.db")
_DB_PATH = os.path.normpath(_DB_PATH)


def _connect() -> sqlite3.Connection:
    """Open a connection with row_factory so results are dicts."""
    conn = sqlite3.connect(_DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def _init_db() -> None:
    """Create tables if they don't exist."""
    with _connect() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS audit_history (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp     REAL    NOT NULL,
                filename      TEXT    NOT NULL,
                energy_j      REAL,
                carbon_g      REAL,
                duration_s    REAL,
                grid_intensity REAL,
                source        TEXT    DEFAULT 'live'
            );

            CREATE TABLE IF NOT EXISTS carbon_budgets (
                filename  TEXT  PRIMARY KEY,
                budget_g  REAL  NOT NULL
            );
        """)
        conn.commit()


# Initialise on import
_init_db()


# ---------------------------------------------------------------------------
# Public API — all synchronous, safe to call from run_in_executor
# ---------------------------------------------------------------------------

def insert_audit(
    filename: str,
    energy_j: float,
    carbon_g: float,
    duration_s: float,
    grid_intensity: float,
    source: str = "live",
) -> None:
    """Record one audit result into audit_history."""
    with _connect() as conn:
        conn.execute(
            """INSERT INTO audit_history
               (timestamp, filename, energy_j, carbon_g, duration_s, grid_intensity, source)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (time.time(), filename, energy_j, carbon_g, duration_s, grid_intensity, source),
        )
        conn.commit()


def get_history(filename: str, limit: int = 20) -> list[dict]:
    """Return the most recent `limit` audits for `filename`, newest first."""
    with _connect() as conn:
        rows = conn.execute(
            """SELECT id, timestamp, filename, energy_j, carbon_g, duration_s,
                      grid_intensity, source
               FROM audit_history
               WHERE filename = ?
               ORDER BY timestamp DESC
               LIMIT ?""",
            (filename, limit),
        ).fetchall()
    return [dict(row) for row in rows]


def upsert_budget(filename: str, budget_g: float) -> None:
    """Insert or replace the carbon budget for `filename`."""
    with _connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO carbon_budgets (filename, budget_g) VALUES (?, ?)",
            (filename, budget_g),
        )
        conn.commit()


def get_budget(filename: str) -> float | None:
    """Return the budget in grams for `filename`, or None if not set."""
    with _connect() as conn:
        row = conn.execute(
            "SELECT budget_g FROM carbon_budgets WHERE filename = ?",
            (filename,),
        ).fetchone()
    return float(row["budget_g"]) if row else None
