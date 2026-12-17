"""Kept for the original desktop shortcut. Use the current, owner-only controller."""
import os, sys
from pathlib import Path
entry=Path(__file__).resolve().with_name("pocket.py")
os.execv(sys.executable,[sys.executable,"-I",str(entry),*(sys.argv[1:] or ["menu"])])
