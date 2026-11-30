# /// script
# requires-python = ">=3.10"
# dependencies = ["tokenizers==0.22.1", "tiktoken==0.12.0"]
# ///
"""Compute token counts of the fingerprint probes with published tokenizers.

Usage:
    uv run scripts/tokenizer-reference.py --cache .cache/tokenizers > /tmp/open.json
    node scripts/merge-reference.mjs /tmp/open.json

The output lists, for each tokenizer, the count of the baseline prompt
(prefix + suffix) and the delta each probe adds. The checker compares these
deltas with the deltas an endpoint reports in `usage`.

Only files are downloaded; no model code is executed. The Kimi K2 split
pattern is copied from tokenization_kimi.py (see KIMI_PATTERN below).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent

HF = "https://huggingface.co/{repo}/resolve/{rev}/{file}"

# (id, label, family, repo, revision, file)
HF_TOKENIZERS = [
    ("deepseek-v4", "DeepSeek-V4 tokenizer", "deepseek", "deepseek-ai/DeepSeek-V4.1-Flash", "main", "tokenizer.json"),
    ("deepseek-v3", "DeepSeek-V3 tokenizer", "deepseek", "deepseek-ai/DeepSeek-V3.1", "main", "tokenizer.json"),
    ("qwen3.8", "Qwen3.8 tokenizer", "qwen", "Qwen/Qwen3.8-27B", "main", "tokenizer.json"),
    ("qwen3", "Qwen3 tokenizer", "qwen", "Qwen/Qwen3-8B", "main", "tokenizer.json"),
    ("glm-5.3", "GLM-5.3 tokenizer", "zhipu", "zai-org/GLM-5.3", "main", "tokenizer.json"),
    ("glm-4.6", "GLM-4.6 tokenizer", "zhipu", "zai-org/GLM-4.6", "main", "tokenizer.json"),
    ("minimax-m3", "MiniMax-M3 tokenizer", "minimax", "MiniMaxAI/MiniMax-M3", "main", "tokenizer.json"),
    ("minimax-m2", "MiniMax-M2 tokenizer", "minimax", "MiniMaxAI/MiniMax-M2", "main", "tokenizer.json"),
]

# Kimi ships tiktoken BPE files; K2 and K3 use the same split pattern (tokenization_kimi.py).
KIMIS = [
    ("kimi-k3", "Kimi K3 tokenizer", "moonshot", "moonshotai/Kimi-K3.1-Pro", "main", "tiktoken.model"),
    ("kimi-k2", "Kimi K2 tokenizer", "moonshot", "moonshotai/Kimi-K2-Instruct", "main", "tiktoken.model"),
]

# From tokenization_kimi.py in moonshotai/Kimi-K2-Instruct.
KIMI_PATTERN = "|".join(
    [
        r"""[\p{Han}]+""",
        r"""[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]*[\p{Ll}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]+(?i:'s|'t|'re|'ve|'m|'ll|'d)?""",
        r"""[^\r\n\p{L}\p{N}]?[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]+[\p{Ll}\p{Lm}\p{Lo}\p{M}&&[^\p{Han}]]*(?i:'s|'t|'re|'ve|'m|'ll|'d)?""",
        r"""\p{N}{1,3}""",
        r""" ?[^\s\p{L}\p{N}]+[\r\n]*""",
        r"""\s*[\r\n]+""",
        r"""\s+(?!\S)""",
        r"""\s+""",
    ]
)


def fetch(repo: str, rev: str, file: str, cache: pathlib.Path) -> tuple[pathlib.Path, str]:
    """Download `file` at the commit `rev` resolves to; return (path, commit sha)."""
    with urllib.request.urlopen(f"https://huggingface.co/api/models/{repo}/revision/{rev}", timeout=60) as resp:
        commit = json.load(resp)["sha"]
    dest = cache / repo.replace("/", "__") / commit / file
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(HF.format(repo=repo, rev=commit, file=file), timeout=300) as resp:
            dest.write_bytes(resp.read())
    return dest, commit


def counts(encode, probes: dict) -> dict:
    prefix, suffix = probes["prefix"], probes["suffix"]
    base = len(encode(prefix + suffix))
    deltas = {}
    for p in probes["probes"]:
        deltas[p["id"]] = len(encode(prefix + p["text"] + suffix)) - base
    return {"base": base, "deltas": deltas}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", default=str(ROOT / ".cache" / "tokenizers"))
    args = ap.parse_args()
    cache = pathlib.Path(args.cache)

    import tiktoken
    from tiktoken.load import load_tiktoken_bpe
    from tokenizers import Tokenizer

    probes = json.loads((ROOT / "data" / "probes.json").read_text(encoding="utf-8"))
    out = []

    for name in ("o200k_base", "cl100k_base"):
        enc = tiktoken.get_encoding(name)
        row = counts(lambda s: enc.encode(s, disallowed_special=()), probes)
        out.append({"id": name, "source": f"tiktoken {tiktoken.__version__} ({name})", **row})

    for tid, label, family, repo, rev, file in HF_TOKENIZERS:
        path, commit = fetch(repo, rev, file, cache)
        tok = Tokenizer.from_file(str(path))
        row = counts(lambda s: tok.encode(s, add_special_tokens=False).ids, probes)
        out.append({"id": tid, "source": f"huggingface.co/{repo}@{commit[:12]} {file}", **row})

    for tid, label, family, repo, rev, file in KIMIS:
        path, commit = fetch(repo, rev, file, cache)
        ranks = load_tiktoken_bpe(str(path))
        kenc = tiktoken.Encoding(name=tid, pat_str=KIMI_PATTERN, mergeable_ranks=ranks, special_tokens={})
        row = counts(lambda s, e=kenc: e.encode(s, disallowed_special=()), probes)
        out.append({"id": tid, "source": f"huggingface.co/{repo}@{commit[:12]} {file}", **row})

    json.dump({"probes_version": probes["version"], "tokenizers": out}, sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
