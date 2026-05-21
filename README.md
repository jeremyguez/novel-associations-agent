# Novel Associations LLM Agent

Standalone web app that assesses how **novel** a gene/phenotype association
is, by combining a structured PubMed literature search, an LLM-based
adjudication step, and an Open Targets evidence lookup.

This repository is the lightweight, self-contained version of the agent that
accompanies the All of Us (AoU) study. It ships with **pre-computed results
for the 272 AoU gene/phenotype pairs**, so anyone can browse them without
any API key. With an Anthropic key, you can also run new analyses on any
gene/phenotype pair you like.

## Modes of operation

| Anthropic key | NCBI/PubMed key | Mode               | What you can do                                                                 |
| :-----------: | :-------------: | :----------------- | :------------------------------------------------------------------------------ |
|     yes       |       yes       | **Live (full)**    | Run new analyses at full PubMed speed.                                          |
|     yes       |        no       | **Live (throttled)** | Run new analyses; PubMed requests use a longer delay to stay within rate limits. |
|      no       |        no       | **Browse-only**    | Consult the pre-computed AoU results from the Batch Upload tab.                 |

Keys are never stored in this repository. You enter them either:

- via the **Settings** button in the running web UI (writes a local `.env`), or
- by copying `.env.example` to `.env` and editing it before starting the server.

## Installation

```bash
git clone <this-repo>
cd novel-associations-agent
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Running

```bash
python server.py
```

Then open <http://localhost:5000>. The page redirects to `/novel-associations`.

A banner at the top of the page tells you which mode is currently active.
Click **Settings** (top right) at any time to add or update your keys.

## Browsing the AoU results without any key

1. Start the server (`python server.py`).
2. Open <http://localhost:5000>.
3. Go to the **Batch Upload** tab.
4. Click **Load AoU results (pre-computed)**.

All 272 AoU pairs load instantly from the bundled cache (`data/runs/novel/`).
No requests to Anthropic, PubMed or Open Targets are made.

## Running a new analysis (Anthropic key required)

1. Add your Anthropic key via the Settings modal. Optionally add an NCBI key.
2. Either:
   - Enter a gene name and a phenotype in the search bar (top of the page) for
     a single analysis, or
   - Upload your own TSV in the Batch Upload tab.

Each new run is cached in `data/runs/novel/` and reused on subsequent
identical requests (same model, temperature, prompts and article limits).

## How it works (one paragraph)

For each gene/phenotype pair, the agent: (1) asks the LLM for plausible
synonyms of the phenotype at temperatures 0, 0.1, 0.2 and 0.3 and dedups
them; (2) queries PubMed with `gene AND (phenotype OR synonyms)` plus a
broader fallback query, expanding the gene with HGNC aliases; (3) fetches
abstracts for the resulting PMIDs; (4) asks the LLM to read the abstracts
and assign one of four verdicts (`Novel` / `Hypothesized` / `Existing` /
`Established`) with a free-text justification and a list of cited PMIDs;
(5) cross-checks against Open Targets, mapping disease names with a second
LLM agent and deriving an independent verdict from the maximum association
score. The Anthropic model used by default is `claude-haiku-4-5`.

The prompts that drive each step live in [`prompts/`](prompts/) and are
under version control so the exact behaviour is reproducible.

## Project layout

```
novel-associations-agent/
├── server.py                  # Flask entry point
├── config.py                  # Reads keys from env / .env
├── api/
│   ├── routes_novel.py        # /api/novel/* endpoints (main logic)
│   └── routes_extra.py        # /api/get_top_tissues (GTEx)
├── services/                  # PubMed, LLM, persistence, token tracking
├── parsers/                   # LLM response parsers (XML / regex)
├── utils/                     # Helpers + HGNC alias lookup + GTEx loader
├── prompts/                   # LLM prompts (versioned for reproducibility)
├── templates/novel_associations.html
├── static/                    # CSS / JS / images
└── data/
    ├── aliases.tsv            # HGNC alias table (~2 MB)
    ├── AoU_results.tsv        # 272 AoU gene/phenotype pairs (preset)
    ├── gtex_median_tpm.gct.gz # GTEx v8 median TPM (for the "Top tissues" panel)
    └── runs/novel/            # Pre-computed cache for the AoU pairs (272 files)
```

## API endpoints

- `GET  /api/novel/check_keys` — returns `{anthropic, ncbi, mode}`.
- `POST /api/novel/save_keys` — JSON `{"anthropic_key": "...", "ncbi_key": "..."}`; writes them to `.env`.
- `POST /api/novel/assess_novelty` — runs a new analysis (401 if no Anthropic key).
- `POST /api/novel/batch_preload` — returns cached results for a list of pairs (works without any key).
- `GET  /api/novel/aou_tsv` — serves the bundled AoU preset TSV.
- `GET  /api/get_top_tissues?gene_name=<X>` — top 10 GTEx tissues for a gene.

## License

MIT — see [`LICENSE`](LICENSE).
