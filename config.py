"""Configuration for the standalone Novel Associations LLM Agent.

API keys are never embedded in the repo. They are either:
  - read from a local `.env` file at startup, or
  - entered by the user at runtime via the Settings modal in the web UI,
    which writes them into the same local `.env` file via /api/novel/save_keys.

A missing key does NOT crash the app: the UI will fall back to a
"browse-only" mode (pre-computed AoU cache) when no Anthropic key is set.
"""
import os
from dotenv import load_dotenv

APP_ROOT = os.path.dirname(os.path.realpath(__file__))
load_dotenv(os.path.join(APP_ROOT, '.env'))

ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY") or None
NCBI_API_KEY = os.environ.get("NCBI_API_KEY") or None

BASE_URL_NCBI = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"

DATA_DIR = os.path.join(APP_ROOT, 'data')
RUNS_BASE_DIR = os.path.join(DATA_DIR, 'runs')
NOVEL_RUNS_DIR = os.path.join(RUNS_BASE_DIR, 'novel')

LLM_MAX_RETRIES = 3
LLM_INITIAL_DELAY = 2
API_REQUEST_TIMEOUT = 30
