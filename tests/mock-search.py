#!/usr/bin/env python3
"""Minimal offline MCP fixture for the mobile health test, inside a disposable HOME."""

import json
import sys
import re
from pathlib import Path

if sys.argv[1:]==["check"]:
    # Only emulate the provider check inside this disposable fixture.
    home = Path.home().resolve()
    disposable = r"/(?:private/)?tmp/opk-[a-zA-Z0-9]+/user" if sys.platform == "darwin" else r"(?:/[^/]+)*/opk-[a-zA-Z0-9]+/user"
    if re.fullmatch(disposable, str(home)) and (
        home / ".config/omp-pocket/search.token"
    ).read_text() == "offline-test-grant":
        print("allowed")
        sys.exit(0)
    sys.exit(1)

for line in sys.stdin:
    message = json.loads(line)
    if "id" not in message:
        continue
    params = message.get("params", {})
    method = message.get("method")
    if method == "initialize":
        result = {
            "protocolVersion": params["protocolVersion"],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "offline", "version": "1"},
        }
    elif method == "tools/list":
        result = {"tools": [{
            "name": "query_index",
            "description": "Offline diagnostic",
            "inputSchema": {"type": "object", "properties": {}},
        }]}
    elif method == "tools/call":
        if params["name"] != "query_index" or params["arguments"] != {
            "text": "OMP Pocket connectivity check", "k": 2,
        }:
            raise ValueError("unexpected test request")
        payload = {"missing": [], "evidence": [{"score_vec": 0.76, "text": "fixture-only-data"}]}
        result = {"content": [{"type": "text", "text": json.dumps(payload)}]}
    else:
        result = {}
    print(json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result}), flush=True)
