#!/usr/bin/env python3
"""Generate relay/api-index.json from @jlceda/pro-api-types index.d.ts.

The index powers the relay-local ``doc_api`` MCP tool (the equivalent of the
official easyeda-client-cli ``doc`` API-reference commands), so it must work
even when the EasyEDA plugin is offline.

Source: extension/node_modules/@jlceda/pro-api-types/index.d.ts
        (@jlceda/pro-api-types 0.4.33, Apache-2.0, by JLCEDA)
Output: relay/api-index.json (deploy next to eda_relay.py)

Contents:
  - namespaces: eda.<namespace> -> class name (public fields of class EDA)
  - classes:    class name -> {namespace, methods[{name, signature}], fields}
  - enums:      enum name -> {member: value}

Only public members are indexed. Interfaces/type aliases are not indexed
(method signatures still reference them by name).
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_INPUT = os.path.join(
    HERE, "..", "extension", "node_modules", "@jlceda", "pro-api-types",
    "index.d.ts")
DEFAULT_OUTPUT = os.path.join(HERE, "api-index.json")


def strip_comments(text):
    """Remove /* */ and // comments, preserving string literals."""
    out = []
    i, n = 0, len(text)
    quote = None
    while i < n:
        c = text[i]
        if quote:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if c == quote:
                quote = None
            i += 1
            continue
        if c in ("'", '"', "`"):
            quote = c
            out.append(c)
            i += 1
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = n if end < 0 else end + 2
            out.append(" ")
        elif text.startswith("//", i):
            end = text.find("\n", i)
            i = n if end < 0 else end
        else:
            out.append(c)
            i += 1
    return "".join(out)


def match_brace(text, open_idx):
    """Index of the '}' matching text[open_idx] == '{' (strings respected)."""
    depth = 0
    quote = None
    i = open_idx
    while i < len(text):
        c = text[i]
        if quote:
            if c == "\\":
                i += 2
                continue
            if c == quote:
                quote = None
        elif c in ("'", '"', "`"):
            quote = c
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise ValueError("unbalanced braces")


def split_top_level(body, sep):
    """Split body on sep occurring at brace/paren/bracket depth 0."""
    parts, depth, quote, start = [], 0, None, 0
    i = 0
    while i < len(body):
        c = body[i]
        if quote:
            if c == "\\":
                i += 2
                continue
            if c == quote:
                quote = None
        elif c in ("'", '"', "`"):
            quote = c
        elif c in "{([":
            depth += 1
        elif c in "})]":
            depth -= 1
        elif c == sep and depth == 0:
            parts.append(body[start:i])
            start = i + 1
        i += 1
    parts.append(body[start:])
    return parts


def norm(sig):
    return re.sub(r"\s+", " ", sig).strip().rstrip(";").strip()


METHOD_RE = re.compile(
    r"^(?:static\s+|abstract\s+)*(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*(?:<|\()")
FIELD_RE = re.compile(r"^(?:static\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*\??\s*:")


def parse_class_body(body):
    methods, fields = [], []
    for raw in split_top_level(body, ";"):
        member = norm(raw)
        if not member.startswith("public "):
            continue
        member = member[len("public "):].strip()
        if member.startswith("constructor"):
            continue
        m = METHOD_RE.match(member)
        if m:
            methods.append({"name": m.group(1), "signature": member})
            continue
        f = FIELD_RE.match(member)
        if f:
            fields.append({"name": f.group(1), "signature": member})
    return methods, fields


def parse_enum_body(body):
    members = {}
    for raw in split_top_level(body, ","):
        item = norm(raw)
        if not item:
            continue
        m = re.match(r"^([A-Za-z_$][\w$]*)\s*(?:=\s*(.+))?$", item)
        if not m:
            continue
        name, value = m.group(1), (m.group(2) or "").strip()
        if len(value) >= 2 and value[0] in "'\"" and value[-1] == value[0]:
            value = value[1:-1]
        elif re.fullmatch(r"-?\d+", value or ""):
            value = int(value)
        elif re.fullmatch(r"-?\d+\.\d+", value or ""):
            value = float(value)
        members[name] = value
    return members


def build_index(text, source_name):
    text = strip_comments(text)
    classes, enums = {}, {}
    decl_re = re.compile(r"\b(class|enum)\s+([A-Za-z_$][\w$]*)[^{]*\{")
    pos = 0
    while True:
        m = decl_re.search(text, pos)
        if not m:
            break
        open_idx = m.end() - 1
        close_idx = match_brace(text, open_idx)
        body = text[open_idx + 1:close_idx]
        kind, name = m.group(1), m.group(2)
        if kind == "class":
            methods, fields = parse_class_body(body)
            classes[name] = {"namespace": None, "methods": methods,
                             "fields": fields}
        else:
            enums[name] = parse_enum_body(body)
        pos = close_idx + 1

    # eda namespaces come from the public fields of class EDA.
    namespaces = {}
    eda = classes.get("EDA", {})
    for field in eda.get("fields", []):
        m = re.match(r"^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$",
                     field["signature"])
        if m:
            namespaces[m.group(1)] = m.group(2)
            if m.group(2) in classes:
                classes[m.group(2)]["namespace"] = m.group(1)

    return {
        "source": source_name,
        "package": "@jlceda/pro-api-types",
        "version": "0.4.33",
        "license": "Apache-2.0",
        "namespaces": namespaces,
        "classes": classes,
        "enums": enums,
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--input", default=DEFAULT_INPUT,
                    help="path to pro-api-types index.d.ts")
    ap.add_argument("--output", default=DEFAULT_OUTPUT,
                    help="path to write api-index.json")
    args = ap.parse_args(argv)

    with open(args.input, encoding="utf-8") as fh:
        text = fh.read()
    index = build_index(text, os.path.basename(args.input))

    with open(args.output, "w", encoding="utf-8") as fh:
        json.dump(index, fh, ensure_ascii=False, separators=(",", ":"))
        fh.write("\n")

    n_methods = sum(len(c["methods"]) for c in index["classes"].values())
    n_fields = sum(len(c["fields"]) for c in index["classes"].values())
    n_members = sum(len(e) for e in index["enums"].values())
    size = os.path.getsize(args.output)
    print(f"wrote {args.output} ({size} bytes)")
    print(f"namespaces: {len(index['namespaces'])}")
    print(f"classes:    {len(index['classes'])}")
    print(f"methods:    {n_methods} (public, incl. overloads)")
    print(f"fields:     {n_fields} (public)")
    print(f"enums:      {len(index['enums'])} ({n_members} members)")
    if not index["namespaces"] or not index["classes"]:
        print("ERROR: empty index — input format changed?", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
