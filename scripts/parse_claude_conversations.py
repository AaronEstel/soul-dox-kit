#!/usr/bin/env python3
"""Parse Anthropic Claude conversation export into Soul Dox daily timeline entries.

Usage:
    python scripts/parse_claude_conversations.py _raw/llm-chats/Claude/extracted/conversations.json
    python scripts/parse_claude_conversations.py ... --dry-run
"""

import argparse
import json
import os
import re
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

def find_data_root() -> Path:
    """The data repo: $SOULDOX_DATA, else the nearest folder at or above the current one holding
    soul-dox.config.js, else the folder above scripts/ (single-repo layout)."""
    if os.environ.get("SOULDOX_DATA"):
        return Path(os.environ["SOULDOX_DATA"]).resolve()
    for d in [Path.cwd(), *Path.cwd().parents]:
        if (d / "soul-dox.config.js").exists():
            return d
    return Path(__file__).resolve().parent.parent


REPO_ROOT = find_data_root()
TIMELINE_DAILY = REPO_ROOT / "timeline" / "daily"
SOURCE_LABEL = "Claude/conversations.json"


def parse_date(ts: str) -> datetime:
    ts = ts.replace("Z", "+00:00")
    return datetime.fromisoformat(ts)


def first_sentences(text: str, max_chars: int = 220) -> str:
    """Return opening text up to a sentence/paragraph boundary near max_chars."""
    # Strip markdown bold headers (e.g. "**Overview**\n\n")
    text = re.sub(r"^\*\*[^*]+\*\*\s*\n+", "", text.strip())
    text = text.strip()
    # Break at first newline if it appears early — keeps list items single-line
    newline_idx = text.find("\n")
    if newline_idx != -1 and newline_idx < max_chars:
        text = text[:newline_idx].rstrip()
        if text:
            return text if len(text) <= max_chars else text[:max_chars].rstrip() + "…"
    if len(text) <= max_chars:
        return text
    truncated = text[:max_chars]
    # Prefer to break at a sentence boundary
    for sep in (". ", "! ", "? "):
        idx = truncated.rfind(sep)
        if idx > 80:
            return text[: idx + 1]
    return truncated.rstrip() + "…"


def first_human_message(conv: dict) -> str:
    """Extract first human message text as fallback when no summary exists."""
    for msg in conv.get("chat_messages", []):
        if msg.get("sender") == "human":
            text = (msg.get("text") or "").strip()
            if text:
                return first_sentences(text)
    return "(no content)"


def make_event_line(conv: dict) -> str:
    dt = parse_date(conv["created_at"])
    time_str = dt.strftime("%H:%M")
    name = conv.get("name") or "Untitled conversation"
    summary = (conv.get("summary") or "").strip()
    if summary:
        excerpt = first_sentences(summary)
    else:
        excerpt = first_human_message(conv)
    uuid = conv.get("uuid", "")
    return f"- {time_str} **{name}** — {excerpt} — *Source: {SOURCE_LABEL} `{uuid}`*"


def build_new_file(date_str: str, convs: list) -> str:
    lines = [f"# {date_str}", "", "## Events"]
    for conv in sorted(convs, key=lambda c: c["created_at"]):
        lines.append(make_event_line(conv))
    lines += ["", "## Notes", ""]
    return "\n".join(lines)


def merge_into_existing(content: str, convs: list) -> str:
    """Append only conversations not already present (checked by UUID)."""
    new_lines = []
    for conv in sorted(convs, key=lambda c: c["created_at"]):
        uuid = conv.get("uuid", "")
        if uuid and uuid not in content:
            new_lines.append(make_event_line(conv))

    if not new_lines:
        return content  # nothing to add

    # Insert new lines before "## Notes" if present, else before end of file
    notes_idx = content.find("\n## Notes")
    block = "\n".join(new_lines) + "\n"
    if notes_idx != -1:
        return content[:notes_idx] + "\n" + block + content[notes_idx:]
    return content.rstrip() + "\n" + block


def main():
    parser = argparse.ArgumentParser(description="Import Claude conversations into timeline")
    parser.add_argument("conversations_json", help="Path to conversations.json from export")
    parser.add_argument("--dry-run", action="store_true", help="Preview without writing files")
    args = parser.parse_args()

    with open(args.conversations_json, encoding="utf-8") as f:
        conversations = json.load(f)

    print(f"Loaded {len(conversations)} conversations")

    by_date: dict[str, list] = defaultdict(list)
    for conv in conversations:
        date_str = parse_date(conv["created_at"]).strftime("%Y-%m-%d")
        by_date[date_str].append(conv)

    print(f"Spanning {len(by_date)} unique dates")

    if not args.dry_run:
        TIMELINE_DAILY.mkdir(parents=True, exist_ok=True)

    created = updated = skipped = 0

    for date_str in sorted(by_date.keys()):
        convs = by_date[date_str]
        daily_path = TIMELINE_DAILY / f"{date_str}.md"

        if daily_path.exists():
            existing = daily_path.read_text(encoding="utf-8")
            merged = merge_into_existing(existing, convs)
            if merged == existing:
                skipped += 1
                continue
            content = merged
            updated += 1
        else:
            content = build_new_file(date_str, convs)
            created += 1

        if args.dry_run:
            print(f"\n{'[NEW]' if not daily_path.exists() else '[UPDATE]'} {date_str}")
            print(content[:600])
            if len(content) > 600:
                print("  …")
        else:
            daily_path.write_text(content, encoding="utf-8")

    print(f"\nDone — created: {created}  updated: {updated}  skipped (no change): {skipped}")


if __name__ == "__main__":
    main()
