#!/usr/bin/env python3
"""Create a private, verified production SQL export from the local D1 mirror."""

import argparse
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from contextlib import closing
from decimal import Decimal

ROOT = Path(__file__).resolve().parents[1]
D1_STORAGE = Path("v3/d1/miniflare-D1DatabaseObject")
LOCAL_ONLY_TABLES = (
    "api_keys", "sessions", "oauth_codes", "oauth_tokens",
    "oauth_revoked_access_tokens", "oauth_clients", "mfa_challenges", "login_attempts",
    "mobile_devices", "impersonation_session_logs", "impersonation_sessions",
    "family_export_chunks", "family_exports", "jobs", "snapshots", "mcp_requests",
)


COUNT_TABLES = ("accounts", "entries", "users", "transfers", "budgets", "categories", "tags", "rules")
SUMMARY_QUERIES = (
    "SELECT key AS table_name,value AS row_count FROM json_each(json_object("
    + ",".join(f"'{table}',(SELECT count(*) FROM {table})" for table in COUNT_TABLES) + "))",
    "SELECT currency,amount FROM ledger WHERE kind='transaction' AND transfer_id IS NULL ORDER BY id",
    "SELECT id,opening_balance FROM accounts ORDER BY id",
    "SELECT account_id,amount FROM ledger WHERE kind<>'valuation' ORDER BY id",
)


def summary(results):
    count_rows, transaction_rows, account_rows, posted_rows = results
    totals = {}
    for currency, amount in transaction_rows:
        signed = Decimal(amount)
        currency_totals = totals.setdefault(currency, [Decimal(0), Decimal(0)])
        index = 0 if signed < 0 else 1
        currency_totals[index] += abs(signed)
    balances = {
        account_id: {"opening_balance": opening_balance, "net_posted": Decimal(0)}
        for account_id, opening_balance in account_rows
    }
    for account_id, amount in posted_rows:
        balances[account_id]["net_posted"] += Decimal(amount)
    for balance in balances.values():
        balance["net_posted"] = str(balance["net_posted"])
    return {"counts": dict(count_rows), "ledger_by_account": balances, "totals_by_currency": {
        currency: {"income": str(income), "expense": str(expense)}
        for currency, (income, expense) in sorted(totals.items())
    }}


def local_summary(db):
    return summary(db.execute(query) for query in SUMMARY_QUERIES)


def verify_d1(output, config, local_target):
    args = ["--local", "--persist-to", str(local_target)] if local_target else ["--remote"]
    result = subprocess.run([
        str(ROOT / "node_modules/.bin/wrangler"), "d1", "execute", "DB",
        "--config", str(config), "--json", *args, "--command", ";\n".join(SUMMARY_QUERIES),
    ], cwd=ROOT, capture_output=True, text=True, env={**os.environ, "WRANGLER_SEND_METRICS": "false"})
    if result.returncode:
        raise RuntimeError("Wrangler could not query the D1 target. Check the binding and authorization.")
    sets = json.loads(result.stdout)
    actual = summary([list(row.values()) for row in group["results"]] for group in sets)
    if actual != json.loads((output / "summary.json").read_text(encoding="utf-8")):
        raise RuntimeError("D1 counts or financial totals differ from the prepared local export.")
    print("D1 record counts and financial totals match the prepared export.")


def verify(db):
    if db.execute("PRAGMA integrity_check").fetchone() != ("ok",):
        raise RuntimeError("SQLite integrity check failed.")
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise RuntimeError("SQLite foreign key check failed.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New private directory outside the repository")
    parser.add_argument("--mirror", type=Path, default=ROOT / ".wrangler/mirror")
    parser.add_argument("--verify-config", type=Path, help="Verify a previously imported target using this Wrangler config")
    parser.add_argument("--local-target", type=Path, help="Local Wrangler state to verify instead of remote D1")
    args = parser.parse_args()
    os.umask(0o077)
    output = args.output.resolve()
    if output.is_relative_to(ROOT):
        parser.error("The output directory must be outside the repository.")
    if args.verify_config:
        verify_d1(output,args.verify_config.resolve(),args.local_target)
        return
    sources = sorted(p for p in (args.mirror / D1_STORAGE).glob("*.sqlite") if p.name != "metadata.sqlite")
    if len(sources) != 1:
        parser.error("Expected exactly one D1 database in the mirror directory.")
    output.mkdir(mode=0o700)
    snapshot = output / "mirror-backup.sqlite"
    copy = output / "staging" / D1_STORAGE / sources[0].name
    copy.parent.mkdir(parents=True)
    with closing(sqlite3.connect(sources[0].resolve().as_uri() + "?mode=ro", uri=True)) as source, \
         closing(sqlite3.connect(snapshot)) as backup, closing(sqlite3.connect(copy)) as staging:
        source.backup(backup)
        verify(backup)
        backup.backup(staging)

    subprocess.run([
        str(ROOT / "node_modules/.bin/wrangler"), "d1", "migrations", "apply", "DB",
        "--local", "--persist-to", str(output / "staging"),
    ], cwd=ROOT, check=True, env={**os.environ, "WRANGLER_SEND_METRICS": "false"})

    export = output / "production.sql"
    with closing(sqlite3.connect(copy)) as db:
        db.execute("PRAGMA foreign_keys=ON")
        if db.execute("SELECT 1 FROM jobs WHERE state IN ('pending','running') LIMIT 1").fetchone():
            raise RuntimeError("Wait for pending mirror jobs to finish before taking a production snapshot.")
        before = local_summary(db)
        with db:
            for table in LOCAL_ONLY_TABLES:
                db.execute(f"DELETE FROM {table}")
        verify(db)
        if local_summary(db) != before:
            raise RuntimeError("Preparing the export changed financial data.")
        # Create both ends of each foreign key before loading rows, and install
        # triggers after the data so historical rows retain their stored values.
        tables, remaining = [], []
        for statement in db.iterdump():
            if statement.startswith("CREATE TABLE"):
                tables.append(statement)
            elif statement not in ("BEGIN TRANSACTION;", "COMMIT;") and not statement.startswith('INSERT INTO "_cf_KV"'):
                remaining.append(statement)
        with export.open("x",encoding="utf-8") as file:
            file.write("PRAGMA defer_foreign_keys=ON;\n")
            for statement in (*tables, *remaining):
                if not statement.startswith('CREATE TABLE "_cf_KV"'):
                    file.write(statement + "\n")
    (output / "summary.json").write_text(json.dumps(before,indent=2)+"\n",encoding="utf-8")
    print(f"Verified private export: {export}")


if __name__ == "__main__":
    main()
