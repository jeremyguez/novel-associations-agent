"""API routes for the Novel Associations LLM Agent."""
import os
import json
import re
import requests
from flask import Blueprint, request, jsonify
import glob
import random
import time

from config import NOVEL_RUNS_DIR as RUNS_DIR, APP_ROOT, DATA_DIR
from utils.helpers import load_prompt
from services.llm_service import (
    call_llm_with_usage, LLMOverloadedError, NoAnthropicKeyError
)
from services.run_persistence_service import RunPersistenceService
from services.pubmed_service import (
    fetch_abstracts,
    format_articles_for_llm,
    deduplicate_articles,
    make_api_request_with_retry
)
from parsers.llm_parsers import (
    parse_phenotype_synonyms_response,
    parse_novelty_assessment_response
)
from config import BASE_URL_NCBI
from services.token_tracker import get_tracker
from utils.data_loader import data_loader


def _get_ncbi_api_key():
    """Dynamic lookup so a runtime-saved key is picked up immediately."""
    key = os.environ.get("NCBI_API_KEY")
    return key if key and len(key) > 5 else None


def _has_anthropic_key():
    key = os.environ.get("ANTHROPIC_API_KEY")
    return bool(key and len(key) > 10)


bp_novel = Blueprint('api_novel', __name__, url_prefix='/api/novel')
OPEN_TARGETS_URL = "https://api.platform.opentargets.org/api/v4/graphql"
AOU_PRESET_PATH = os.path.join(DATA_DIR, "AoU_results.tsv")

MAX_ARTICLES_LIMIT = 50
DEFAULT_MAX_PRIMARY = 30
DEFAULT_MAX_SECONDARY = 20


def _clamp_max_articles(raw_value, fallback, min_value=1):
    """Clamp a user-supplied article count into [min_value, MAX_ARTICLES_LIMIT]."""
    try:
        value = int(raw_value)
    except (TypeError, ValueError):
        return fallback
    if value < min_value:
        return min_value
    if value > MAX_ARTICLES_LIMIT:
        return MAX_ARTICLES_LIMIT
    return value


def search_pubmed_gene_phenotype(
    gene_name,
    phenotype,
    phenotype_terms,
    max_results_primary=30,
    max_results_secondary=20,
    delay_ms=0,
    gene_aliases=None
):
    """
    Searches PubMed for articles mentioning:
    1) gene AND any phenotype term (primary search, max_results_primary)
    2) gene AND (phenotype OR disease OR syndrome OR association OR trait) (secondary search, max_results_secondary)
    Combines, deduplicates, then fetches summaries.
    Returns (articles, alias_hits) where alias_hits are aliases that contributed at least one unique PMID.
    """
    print(f"INFO: Searching PubMed for {gene_name} AND phenotypes: {phenotype_terms}")
    
    def _maybe_random_delay():
        if not delay_ms or delay_ms <= 0:
            return
        wait_ms = random.uniform(delay_ms, delay_ms * 10)
        time.sleep(wait_ms / 1000.0)

    def _run_esearch(term, retmax):
        params = {
            "db": "pubmed",
            "term": term,
            "retmax": retmax,
            "sort": "relevance",
            "usehistory": "y",
            "retmode": "json"
        }
        if NCBI_API_KEY:
            params['api_key'] = NCBI_API_KEY
        _maybe_random_delay()
        resp = make_api_request_with_retry(f"{BASE_URL_NCBI}esearch.fcgi", params)
        _maybe_random_delay()
        return resp
    
    def _fetch_summaries(pmids):
        if not pmids:
            return None
        params = {
            "db": "pubmed",
            "id": ",".join(pmids),
            "retmode": "json"
        }
        if NCBI_API_KEY:
            params['api_key'] = NCBI_API_KEY
        _maybe_random_delay()
        resp = make_api_request_with_retry(f"{BASE_URL_NCBI}esummary.fcgi", params)
        _maybe_random_delay()
        return resp
    
    def _apply_random_delay():
        if not delay_ms or delay_ms <= 0:
            return
        wait_ms = random.uniform(delay_ms, delay_ms * 10)
        time.sleep(wait_ms / 1000.0)

    # Build clauses: one for the main gene, one OR-combined for aliases (without main)
    main_gene = (gene_name or "").strip()
    alias_tokens = []
    seen_tokens = set()
    for tok in list(gene_aliases or []):
        normalized = (tok or "").strip()
        if not normalized:
            continue
        upper = normalized.upper()
        if upper in seen_tokens or upper == main_gene.upper():
            continue
        seen_tokens.add(upper)
        alias_tokens.append(normalized)

    gene_clause_main = f'"{main_gene}"[Title/Abstract]' if main_gene else ""
    gene_clause_alias = " OR ".join([f'"{tok}"[Title/Abstract]' for tok in alias_tokens])

    # Queries
    phenotype_query = " OR ".join([f'"{term}"[Title/Abstract]' for term in phenotype_terms])
    secondary_query = '"phenotype"[Title/Abstract] OR "disease"[Title/Abstract] OR "syndrome"[Title/Abstract] OR "association"[Title/Abstract] OR "trait"[Title/Abstract]'

    primary_pmids = []
    secondary_pmids = []
    seen_pmids = set()

    alias_hits = []

    def _collect(pmids, target_list, max_len):
        added = False
        for pmid in pmids:
            if pmid not in seen_pmids and len(target_list) < max_len:
                target_list.append(pmid)
                seen_pmids.add(pmid)
                added = True
        return added

    # Main gene searches
    try:
        if gene_clause_main:
            _apply_random_delay()
            if max_results_primary > 0:
                primary_term_main = f'(({gene_clause_main})) AND ({phenotype_query})'
                primary_resp_main = _run_esearch(primary_term_main, max_results_primary)
                if primary_resp_main:
                    pmids = primary_resp_main.json().get("esearchresult", {}).get("idlist", [])
                    _collect(pmids, primary_pmids, max_results_primary)
            _apply_random_delay()
            if max_results_secondary > 0:
                secondary_term_main = f'(({gene_clause_main})) AND ({secondary_query})'
                secondary_resp_main = _run_esearch(secondary_term_main, max_results_secondary)
                if secondary_resp_main:
                    pmids = secondary_resp_main.json().get("esearchresult", {}).get("idlist", [])
                    _collect(pmids, secondary_pmids, max_results_secondary)
    except Exception as e:
        print(f"ERROR: Failed to parse PubMed search results for main gene: {e}")

    # Alias OR searches (excluding main gene)
    try:
        if gene_clause_alias:
            remaining_primary = max_results_primary - len(primary_pmids)
            remaining_secondary = max_results_secondary - len(secondary_pmids)

            if remaining_primary > 0:
                _apply_random_delay()
                primary_term_alias = f'(({gene_clause_alias})) AND ({phenotype_query})'
                primary_resp_alias = _run_esearch(primary_term_alias, remaining_primary)
                if primary_resp_alias:
                    pmids = primary_resp_alias.json().get("esearchresult", {}).get("idlist", [])
                    if _collect(pmids, primary_pmids, max_results_primary):
                        alias_hits = alias_tokens

            if remaining_secondary > 0:
                _apply_random_delay()
                secondary_term_alias = f'(({gene_clause_alias})) AND ({secondary_query})'
                secondary_resp_alias = _run_esearch(secondary_term_alias, remaining_secondary)
                if secondary_resp_alias:
                    pmids = secondary_resp_alias.json().get("esearchresult", {}).get("idlist", [])
                    if _collect(pmids, secondary_pmids, max_results_secondary):
                        if not alias_hits:
                            alias_hits = alias_tokens
    except Exception as e:
        print(f"ERROR: Failed to parse PubMed search results for aliases: {e}")

    dedup_pmids = primary_pmids + secondary_pmids

    if not dedup_pmids:
        print(f"INFO: No articles found for {gene_name} and phenotypes (including aliases)")
        return [], []

    print(f"INFO: Found {len(dedup_pmids)} unique articles (primary+secondary) after alias expansion")

    summary_response = _fetch_summaries(dedup_pmids)
    if not summary_response:
        print("ERROR: Failed to fetch article summaries")
        return [], alias_hits
    
    _apply_random_delay()
    try:
        summary_data = summary_response.json()
        articles = []
        for pmid in dedup_pmids:
            article_info = summary_data.get("result", {}).get(pmid, {})
            title = article_info.get("title", "No title found")
            pubdate = article_info.get("pubdate", "No date")
            articles.append({
                "pmid": pmid,
                "title": title,
                "pubdate": pubdate,
                "abstract": None
            })
        return articles, alias_hits
    except Exception as e:
        print(f"ERROR: Failed to parse PubMed summaries: {e}")
        return [], alias_hits


@bp_novel.route('/aou_tsv', methods=['GET'])
def get_aou_tsv():
    """
    Serve the AoU preset TSV content for batch upload convenience.
    """
    try:
        if not os.path.isfile(AOU_PRESET_PATH):
            return jsonify({"error": "AoU preset file not found."}), 404
        with open(AOU_PRESET_PATH, "r", encoding="utf-8") as f:
            content = f.read()
        return jsonify({"tsv": content})
    except Exception as e:
        return jsonify({"error": f"Failed to load AoU preset: {e}"}), 500


@bp_novel.route('/check_keys', methods=['GET'])
def check_keys():
    """Report which API keys are currently configured.

    Used by the frontend to decide between live mode and browse-only mode.
    """
    anthropic_ok = _has_anthropic_key()
    ncbi_ok = bool(_get_ncbi_api_key())
    return jsonify({
        "anthropic": anthropic_ok,
        "ncbi": ncbi_ok,
        "mode": (
            "live_full" if anthropic_ok and ncbi_ok
            else "live_throttled" if anthropic_ok
            else "browse_only"
        ),
    })


@bp_novel.route('/save_keys', methods=['POST'])
def save_keys():
    """Persist user-provided API keys to the local .env file.

    The server is meant to run locally, so writing to .env is fine. The
    request body is JSON: {"anthropic_key": "...", "ncbi_key": "..."}.
    Either field is optional; sending an empty string clears that key.
    """
    data = request.json or {}
    anthropic_key = (data.get('anthropic_key') or '').strip()
    ncbi_key = (data.get('ncbi_key') or '').strip()

    env_path = os.path.join(APP_ROOT, ".env")
    existing = {}
    if os.path.exists(env_path):
        try:
            with open(env_path, "r", encoding="utf-8") as f:
                for raw in f:
                    line = raw.strip()
                    if not line or line.startswith('#') or '=' not in line:
                        continue
                    k, v = line.split('=', 1)
                    existing[k.strip()] = v.strip()
        except Exception as e:
            return jsonify({"error": f"Failed to read existing .env: {e}"}), 500

    if 'anthropic_key' in data:
        if anthropic_key:
            existing['ANTHROPIC_API_KEY'] = anthropic_key
            os.environ['ANTHROPIC_API_KEY'] = anthropic_key
        else:
            existing.pop('ANTHROPIC_API_KEY', None)
            os.environ.pop('ANTHROPIC_API_KEY', None)
    if 'ncbi_key' in data:
        if ncbi_key:
            existing['NCBI_API_KEY'] = ncbi_key
            os.environ['NCBI_API_KEY'] = ncbi_key
        else:
            existing.pop('NCBI_API_KEY', None)
            os.environ.pop('NCBI_API_KEY', None)

    try:
        with open(env_path, "w", encoding="utf-8") as f:
            for k, v in existing.items():
                f.write(f"{k}={v}\n")
    except Exception as e:
        return jsonify({"error": f"Failed to write .env: {e}"}), 500

    return jsonify({
        "ok": True,
        "anthropic": _has_anthropic_key(),
        "ncbi": bool(_get_ncbi_api_key()),
    })


def _run_open_targets_query(query, variables=None):
    response = requests.post(
        OPEN_TARGETS_URL,
        json={"query": query, "variables": variables or {}},
        timeout=20
    )
    response.raise_for_status()
    payload = response.json()
    if "errors" in payload:
        raise RuntimeError(payload["errors"])
    return payload.get("data")


def _get_ensembl_id_from_symbol(gene_symbol):
    query = """
    query searchGene($q: String!) {
      search(queryString: $q, entityNames: ["target"]) {
        hits {
          id
          name
          __typename
        }
      }
    }
    """
    data = _run_open_targets_query(query, {"q": gene_symbol})
    hits = (data or {}).get("search", {}).get("hits") or []
    if not hits:
        print(f"ERROR: Open Targets search returned no hits for '{gene_symbol}'. Raw data: {data}")
        return None
    # Pick first hit; prefer exact symbol match if present
    gene_upper = (gene_symbol or "").upper()
    exact = next((h for h in hits if (h.get("name") or "").upper() == gene_upper), None)
    chosen = exact or hits[0]
    ensembl_id = chosen.get("id")
    if not ensembl_id:
        print(f"ERROR: No Ensembl ID found in hit for '{gene_symbol}': {chosen}")
        return None
    return ensembl_id


def _extract_pmid(lit_entry):
    """Normalize a literature entry to a PMID string."""
    if isinstance(lit_entry, dict):
        return lit_entry.get("pmid") or lit_entry.get("pmId") or lit_entry.get("id")
    if lit_entry is None:
        return None
    return str(lit_entry)


def _enrich_with_pubmed_metadata(articles):
    """Fetch titles/pubdates from PubMed for given PMIDs and enrich in place."""
    if not articles:
        return articles
    pmids = [a["pmid"] for a in articles if a.get("pmid")]
    if not pmids:
        return articles

    esummary_url = f"{BASE_URL_NCBI}esummary.fcgi"
    params = {
        "db": "pubmed",
        "id": ",".join(pmids),
        "retmode": "json"
    }
    if NCBI_API_KEY:
        params["api_key"] = NCBI_API_KEY

    resp = make_api_request_with_retry(esummary_url, params)
    if not resp:
        return articles

    try:
        summary = resp.json().get("result", {})
    except Exception as exc:
        print(f"ERROR: Failed to parse PubMed esummary response: {exc}")
        return articles

    lookup = {a["pmid"]: a for a in articles}
    for pmid in pmids:
        info = summary.get(pmid) or {}
        art = lookup.get(pmid)
        if not art:
            continue
        title = info.get("title")
        pubdate = info.get("pubdate")
        if title:
            art["title"] = title
        if pubdate:
            art["year"] = pubdate
    return articles


def _fetch_evidence_for_target_disease(ensembl_id, disease_id, size=25):
    """Fetch literature evidence from Open Targets, then enrich with PubMed titles."""
    query = """
    query targetEvidence($ensemblId: String!, $efoId: String!, $size: Int!) {
      target(ensemblId: $ensemblId) {
        evidences(efoIds: [$efoId], size: $size) {
          rows {
            literature
            publicationYear
            datasourceId
          }
        }
      }
    }
    """
    variables = {"ensemblId": ensembl_id, "efoId": disease_id, "size": size}
    data = _run_open_targets_query(query, variables)
    rows = (
        (data or {})
        .get("target", {})
        .get("evidences", {})
        .get("rows", [])
        or []
    )
    if not rows:
        return []

    articles = []
    seen_pmids = set()
    for row in rows:
        lit_list = row.get("literature") or []
        year = row.get("publicationYear")
        source = row.get("datasourceId")
        for lit in lit_list:
            pmid = _extract_pmid(lit)
            if not pmid or pmid in seen_pmids:
                continue
            seen_pmids.add(pmid)
            articles.append({
                "pmid": str(pmid),
                "title": "",  # will be filled from PubMed
                "abstract": "",
                "year": year,
                "source": source
            })

    return _enrich_with_pubmed_metadata(articles)


def _find_latest_cached_run(gene_name, phenotype, runs_dir):
    safe_phenotype = phenotype.replace(" ", "_").replace("/", "_")
    # Escape special glob characters (like [ and ]) before adding the wildcard
    base_pattern = os.path.join(runs_dir, f"{gene_name}_{safe_phenotype}_novel_run")
    escaped_base = glob.escape(base_pattern)
    pattern = f"{escaped_base}*.json"
    files = glob.glob(pattern)
    if not files:
        return None
    files_sorted = sorted(files)
    latest = files_sorted[-1]
    try:
        with open(latest, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        print(f"ERROR: Failed to load cached run {latest}: {e}")
        return None


def _try_reuse_cached_run(gene_name, phenotype, prompt_templates, params, runs_dir):
    cached = _find_latest_cached_run(gene_name, phenotype, runs_dir)
    if not cached:
        return None
    cached_params = (cached.get("run_parameters") or {})
    if cached_params.get("model") != params.get("model"):
        return None
    if cached_params.get("temperature") != params.get("temperature"):
        return None
    # Treat missing cached values as the historical defaults so older runs
    # (saved before these params existed) remain reusable when the request
    # uses the same defaults.
    cached_max_primary = cached_params.get("max_primary", DEFAULT_MAX_PRIMARY)
    cached_max_secondary = cached_params.get("max_secondary", DEFAULT_MAX_SECONDARY)
    if cached_max_primary != params.get("max_primary"):
        return None
    if cached_max_secondary != params.get("max_secondary"):
        return None
    cached_templates = cached.get("prompt_templates") or {}
    # Compare templates equality
    if cached_templates != (prompt_templates or {}):
        return None
    api_response = cached.get("api_response")
    if api_response:
        return api_response
    return None


def _derive_open_targets_verdict(open_targets_traits):
    """Derive verdict from Open Targets traits.
    
    Returns:
        tuple: (verdict, max_score)
        - verdict: "Established", "Existing", "Hypothesized", "Novel", or "Error"
        - max_score: highest score among matched traits, or None
    """
    max_score = None
    
    # Handle missing or error cases
    if not open_targets_traits:
        return "Novel", 0.0
    
    # If there was an error fetching traits, return "Error" verdict
    if open_targets_traits.get("error"):
        return "Error", 0.0
    
    traits = open_targets_traits.get("traits") or []
    for t in traits:
        if t.get("matched"):
            s = t.get("score")
            if s is None:
                continue
            if max_score is None or s > max_score:
                max_score = s
    
    if max_score is None:
        return "Novel", 0.0
    
    if max_score < 0.2:
        verdict = "Hypothesized"
    elif max_score <= 0.5:
        verdict = "Existing"
    else:
        verdict = "Established"
    return verdict, max_score


def _fetch_traits_for_ensembl_id(ensembl_id, page_size=200):
    # Map disease_id -> {"name": str, "score": float}
    traits = {}
    page_index = 0
    query = """
    query targetDiseaseAssociations($ensembl_id: String!, $size: Int!, $index: Int!) {
      target(ensemblId: $ensembl_id) {
        associatedDiseases(page: { size: $size, index: $index }, includeMeasurements: true) {
          count
          rows {
            score
            disease {
              id
              name
            }
          }
        }
      }
    }
    """
    while True:
        variables = {
            "ensembl_id": ensembl_id,
            "size": page_size,
            "index": page_index
        }
        data = _run_open_targets_query(query, variables)
        target = (data or {}).get("target")
        if not target:
            break
        assoc = target.get("associatedDiseases") or {}
        rows = assoc.get("rows") or []
        total_count = assoc.get("count") or 0
        for row in rows:
            disease = row.get("disease") or {}
            disease_id = disease.get("id")
            disease_name = disease.get("name")
            score = row.get("score")
            if disease_id and disease_name:
                existing = traits.get(disease_id)
                # Keep max score if multiple rows exist
                if not existing or (score is not None and score > existing.get("score", float("-inf"))):
                    traits[disease_id] = {"name": disease_name, "score": score}
        if (page_index + 1) * page_size >= total_count or not rows:
            break
        page_index += 1
    return traits


def _sanitize_gene_for_filename(gene_symbol):
    sanitized = re.sub(r"[^A-Za-z0-9_.-]+", "_", gene_symbol or "")
    return sanitized or "gene"


def fetch_and_save_open_targets_traits(gene_symbol, runs_dir, phenotype, synonyms, model="claude-haiku-4-5", temperature=0.0, tracker=None):
    try:
        ensembl_id = _get_ensembl_id_from_symbol(gene_symbol)
        if not ensembl_id:
            result = {
                "error": f"No Ensembl ID found for symbol '{gene_symbol}'",
                "stage": "search"
            }
            print(f"INFO: Open Targets - {result}")
            return result
        traits = _fetch_traits_for_ensembl_id(ensembl_id)
        sanitized_gene = _sanitize_gene_for_filename(gene_symbol)
        sanitized_phenotype = _sanitize_gene_for_filename(phenotype)
        os.makedirs(runs_dir, exist_ok=True)
        file_path = os.path.join(
            runs_dir,
            f"open_targets_traits_{sanitized_gene}_{sanitized_phenotype}.txt"
        )
        # Preserve insertion order, filter score > 0.05
        filtered_items = []
        for disease_id, payload in traits.items():
            score = payload.get("score")
            if score is None or score <= 0.05:
                continue
            filtered_items.append((disease_id, payload))

        # Build term set for matching (reference + synonyms), lowercase and non-empty
        match_terms = set()
        ref_term = (phenotype or "").strip().lower()
        if ref_term:
            match_terms.add(ref_term)
        for s in synonyms or []:
            t = (s or "").strip().lower()
            if t:
                match_terms.add(t)

        # Match traits: contains any term
        labels_map = {}
        for did, payload in filtered_items:
            name = (payload.get("name") or "").lower()
            is_match = any(term in name for term in match_terms if term)
            labels_map[did] = is_match

        # Second-pass synonym agent (selection from OT disease list)
        ot_synonym_selection_usage = None
        if filtered_items:
            selection_prompt_template = load_prompt('ot_synonym_selection_prompt')
            if selection_prompt_template:
                selection_prompt = selection_prompt_template.format(
                    phenotype=phenotype,
                    disease_list="\n".join(f"- {payload.get('name', '')}" for _, payload in filtered_items)
                )
                try:
                    sel_response = call_llm_with_usage(
                        selection_prompt, model, 0.0, agent_name="ot_synonym_selection_agent"
                    )
                    if sel_response:
                        ot_synonym_selection_usage = sel_response
                        selected = {
                            line.strip().lower()
                            for line in sel_response.get("text", "").splitlines()
                            if line.strip()
                        }
                        if selected:
                            for did, payload in filtered_items:
                                name_lower = (payload.get("name") or "").strip().lower()
                                if name_lower in selected:
                                    labels_map[did] = True
                except Exception as e:
                    print(f"WARNING: OT synonym selection agent failed: {e}")
            else:
                print("WARNING: ot_synonym_selection_prompt not found; skipping OT synonym selection agent.")

        traits_payload = []
        with open(file_path, "w", encoding="utf-8") as f:
            for disease_id, payload in filtered_items:
                name = payload.get("name", "")
                score = payload.get("score")
                score_str = "" if score is None else str(score)
                is_match = labels_map.get(disease_id, False)
                f.write(f"{disease_id}\t{name}\t{score_str}\t{is_match}\n")
                traits_payload.append({
                    "disease_id": disease_id,
                    "name": name,
                    "score": score,
                    "matched": is_match
                })
        # Collect matched traits sorted by score desc
        matched_sorted = sorted(
            [t for t in traits_payload if t["matched"] and t["score"] is not None],
            key=lambda x: x["score"],
            reverse=True
        )
        ot_articles = []
        for t in matched_sorted:
            if len(ot_articles) >= 10:
                break
            # Fetch evidence for each matched trait (don't let this fail the whole process)
            try:
                articles = _fetch_evidence_for_target_disease(ensembl_id, t["disease_id"], size=25)
                for art in articles:
                    if len(ot_articles) >= 10:
                        break
                    ot_articles.append(art)
            except Exception as e:
                print(f"WARNING: Failed to fetch evidence for {t['disease_id']}: {e}")
        result = {
            "ensembl_id": ensembl_id,
            "traits_count": len(filtered_items),
            "file_path": file_path,
            "traits": traits_payload,
            "articles": ot_articles,
            "ot_synonym_selection_usage": ot_synonym_selection_usage
        }
        print(f"INFO: Open Targets - success {result}")
        return result
    except Exception as e:
        error_msg = f"Open Targets fetch failed for {gene_symbol}: {e}"
        result = {
            "error": error_msg,
            "stage": "fetch"
        }
        print(f"ERROR: {result}")
        return result


@bp_novel.route('/batch_preload', methods=['POST'])
def batch_preload():
    """Preload cached results for batch analysis.
    
    Request JSON:
        {
            "entries": [
                {"gene": "GENE1", "phenotype": "Disease1"},
                {"gene": "GENE2", "phenotype": "Disease2"},
                ...
            ],
            "model": "claude-haiku-4-5",
            "temperature": 0.0
        }
    
    Response JSON:
        {
            "cached_results": [
                {"index": 0, "result": {...}},
                {"index": 2, "result": {...}},
                ...
            ],
            "missing_indices": [1, 3, ...]
        }
    """
    data = request.json
    entries = data.get('entries', [])
    model = data.get('model', 'claude-haiku-4-5')
    temperature = data.get('temperature', 0.0)
    max_primary = _clamp_max_articles(data.get('max_primary'), DEFAULT_MAX_PRIMARY)
    max_secondary = _clamp_max_articles(data.get('max_secondary'), DEFAULT_MAX_SECONDARY, min_value=0)
    
    if not entries:
        return jsonify({"cached_results": [], "missing_indices": []})
    
    try:
        # Load prompt templates
        synonyms_prompt_template = load_prompt('phenotype_synonyms_prompt')
        novelty_prompt_template = load_prompt('novelty_assessment_prompt')
        if not synonyms_prompt_template or not novelty_prompt_template:
            return jsonify({"error": "Could not load required prompts."}), 500

        prompt_templates = {
            "phenotype_synonyms_prompt": synonyms_prompt_template,
            "novelty_assessment_prompt": novelty_prompt_template
        }
        
        params = {
            "model": model,
            "temperature": temperature,
            "max_primary": max_primary,
            "max_secondary": max_secondary,
            "ot_match_version": "contains_lower_synonyms_v1"
        }
        
        cached_results = []
        missing_indices = []
        
        for idx, entry in enumerate(entries):
            gene_name = entry.get('gene', '').strip()
            phenotype = entry.get('phenotype', '').strip()
            
            if not gene_name or not phenotype:
                missing_indices.append(idx)
                continue
            
            # Try to reuse cached run
            cached = _try_reuse_cached_run(gene_name, phenotype, prompt_templates, params, RUNS_DIR)
            if cached:
                cached_results.append({
                    "index": idx,
                    "result": cached
                })
            else:
                missing_indices.append(idx)
        
        return jsonify({
            "cached_results": cached_results,
            "missing_indices": missing_indices
        })
        
    except Exception as e:
        print(f"ERROR in batch_preload: {e}")
        return jsonify({"error": f"Batch preload failed: {str(e)}"}), 500


@bp_novel.route('/assess_novelty', methods=['POST'])
def assess_novelty():
    """Main endpoint for novel association assessment.

    Requires a configured Anthropic API key. When no NCBI/PubMed key is set,
    we automatically use a longer delay between PubMed calls to stay within
    public rate limits.
    """
    if not _has_anthropic_key():
        return jsonify({
            "error": (
                "No Anthropic API key configured. Open the Settings modal "
                "to add one, or browse the pre-computed AoU results."
            ),
            "code": "no_anthropic_key",
        }), 401

    data = request.json
    gene_name = data.get('gene_name')
    phenotype = data.get('phenotype')
    model = data.get('model', 'claude-haiku-4-5')
    temperature = data.get('temperature', 0.0)
    # When no NCBI key is configured, PubMed allows ~3 req/s instead of ~10.
    # Triple the default delay so search_pubmed_gene_phenotype's _maybe_random_delay
    # keeps us comfortably below the public rate limit.
    default_delay = 100 if _get_ncbi_api_key() else 350
    delay = data.get('delay', default_delay)
    try:
        delay_ms = max(0, float(delay))
    except (TypeError, ValueError):
        delay_ms = default_delay
    max_primary = _clamp_max_articles(data.get('max_primary'), DEFAULT_MAX_PRIMARY)
    max_secondary = _clamp_max_articles(data.get('max_secondary'), DEFAULT_MAX_SECONDARY, min_value=0)

    if not gene_name or not phenotype:
        return jsonify({"error": "Missing gene_name or phenotype parameter."}), 400
    
    try:
        tracker = get_tracker()
        gene_aliases = data_loader.get_aliases_for_gene(gene_name)

        # Load prompt templates upfront
        synonyms_prompt_template = load_prompt('phenotype_synonyms_prompt')
        novelty_prompt_template = load_prompt('novelty_assessment_prompt')
        if not synonyms_prompt_template or not novelty_prompt_template:
            return jsonify({"error": "Could not load required prompts."}), 500

        prompt_templates = {
            "phenotype_synonyms_prompt": synonyms_prompt_template,
            "novelty_assessment_prompt": novelty_prompt_template
        }

        # Build parameters dict (include matching version to avoid stale cache reuse)
        params = {
            "model": model,
            "temperature": temperature,
            "max_primary": max_primary,
            "max_secondary": max_secondary,
            "ot_match_version": "contains_lower_synonyms_v1"
        }

        # Attempt to reuse latest identical run (same gene, phenotype, prompts, params)
        reused = _try_reuse_cached_run(gene_name, phenotype, prompt_templates, params, RUNS_DIR)
        if reused is not None:
            print(f"INFO: Reusing cached run for {gene_name}-{phenotype}")
            reused["gene_aliases"] = data_loader.get_aliases_for_gene(gene_name)
            return jsonify(reused)

        # Step 1: Generate phenotype synonyms (3 temps: 0, 0.1, 0.2), dedup + concatenate
        print(f"INFO: Step 1 - Generating synonyms for phenotype: {phenotype}")
        synonyms_prompt = synonyms_prompt_template.format(phenotype=phenotype)
        synonym_temps = [0.0, 0.1, 0.2, 0.3]
        synonyms_responses = []
        synonyms = []
        seen_syn = set()

        for temp_run in synonym_temps:
            resp = call_llm_with_usage(
                synonyms_prompt, model, temp_run, agent_name="phenotype_synonyms_agent"
            )
            if not resp:
                print(f"WARNING: Synonym agent returned no response at temperature {temp_run}")
                continue
            synonyms_responses.append(resp)
            parsed_syns = parse_phenotype_synonyms_response(resp.get("text", ""))
            for syn in parsed_syns:
                normalized = syn.strip()
                if normalized and normalized.lower() not in seen_syn:
                    seen_syn.add(normalized.lower())
                    synonyms.append(normalized)

        if not synonyms_responses:
            return jsonify({"error": "Failed to generate phenotype synonyms."}), 500
        
        print("DEBUG: synonyms_responses_count:", len(synonyms_responses), "synonyms:", synonyms)
        
        # Create list of all phenotype terms (original + synonyms)
        all_phenotype_terms = [phenotype] + synonyms
        print(f"INFO: Using phenotype terms: {all_phenotype_terms}")
        
        # Step 2: Search PubMed
        print(f"INFO: Step 2 - Searching PubMed for {gene_name} and phenotype terms")
        articles, alias_hits = search_pubmed_gene_phenotype(
            gene_name,
            phenotype,
            all_phenotype_terms,
            max_results_primary=max_primary,
            max_results_secondary=max_secondary,
            delay_ms=delay_ms,
            gene_aliases=gene_aliases
        )
        
        if not articles:
            # No articles found - but still fetch Open Targets data
            print(f"INFO: No PubMed articles found, fetching Open Targets data for {gene_name}")
            open_targets_traits = fetch_and_save_open_targets_traits(
                gene_name, RUNS_DIR, phenotype, synonyms, model=model, temperature=temperature,
                tracker=tracker
            )
            ot_verdict, ot_max_score = _derive_open_targets_verdict(open_targets_traits)
            
            pubmed_pmids = []
            response_payload = {
                "gene_name": gene_name,
                "gene_aliases": data_loader.get_aliases_for_gene(gene_name),
                "phenotype": phenotype,
                "synonyms": synonyms,
                "verdict": "Novel",
                "justification": f"No articles found in PubMed that mention both {gene_name} and {phenotype} (or its synonyms: {', '.join(synonyms)}). This suggests the association has not been studied or reported in the scientific literature.",
                "articles_found": 0,
                "cited_articles": [],
                "open_targets_traits": open_targets_traits,
                "open_targets_verdict": ot_verdict,
                "open_targets_max_score": ot_max_score
            }
            response_payload["pubmed_pmids"] = pubmed_pmids
            
            # Persist to cache even when no articles found
            persistence_service = RunPersistenceService(RUNS_DIR)
            parsed_result = {
                "verdict": "Novel",
                "justification": response_payload["justification"],
                "pmids": []
            }
            persistence_service.save_novel_run(
                gene_name, phenotype, synonyms, model, [],
                "",  # no raw LLM response
                parsed_result,
                pubmed_pmids=pubmed_pmids,
                prompt_templates=prompt_templates,
                parameters=params,
                api_response=response_payload
            )
            
            return jsonify(response_payload)
        
        # Step 3: Fetch abstracts for all articles
        print(f"INFO: Step 3 - Fetching abstracts for {len(articles)} articles")
        pmids = [a['pmid'] for a in articles]
        abstracts_dict = fetch_abstracts(pmids)
        
        for article in articles:
            article['abstract'] = abstracts_dict.get(article['pmid'], '')
        
        # Step 4: Deduplicate articles
        articles = deduplicate_articles(articles)
        print(f"INFO: After deduplication: {len(articles)} articles")
        
        # Limit to the configured cap (sum of primary + secondary requested)
        article_cap = max_primary + max_secondary
        if len(articles) > article_cap:
            articles = articles[:article_cap]
            print(f"INFO: Limited to top {article_cap} articles")
        
        # Step 5: Format articles for LLM
        articles_str = format_articles_for_llm(articles, use_abstracts=True)

        # Build notes about aliases and homonym handling for the prompt
        alias_note = ""
        dismiss_note = "Dismiss papers that mention acronyms that are not the gene (homonym acronym)."
        if alias_hits:
            alias_list = ", ".join(alias_hits)
            alias_note = f"Note: the following aliases of {gene_name} are included in the paper list: {alias_list}.\n"
            dismiss_note = "Dismiss papers that mention acronyms that are not the gene or its aliases (homonym acronym)."
        
        # Step 6: Call novelty assessment LLM
        print(f"INFO: Step 4 - Assessing novelty with LLM")
        novelty_prompt = novelty_prompt_template.format(
            gene_name=gene_name,
            phenotype=phenotype,
            articles_list=articles_str,
            alias_note=alias_note,
            dismiss_note=dismiss_note
        )
        
        novelty_response = call_llm_with_usage(
            novelty_prompt, model, temperature, agent_name="novelty_assessment_agent"
        )
        
        if not novelty_response:
            return jsonify({"error": "Failed to get novelty assessment from LLM."}), 500
        
        print("DEBUG: novelty_response:", novelty_response)
        # Step 7: Parse response
        all_available_pmids = [a['pmid'] for a in articles]
        parsed_result = parse_novelty_assessment_response(novelty_response.get("text", ""), all_available_pmids)
        
        if not parsed_result:
            return jsonify({
                "error": "Failed to parse novelty assessment response.",
                "raw_response": novelty_response.get("text", "")
            }), 500
        
        # Step 8: Build cited articles list
        articles_by_pmid = {a['pmid']: a for a in articles}
        cited_articles = []
        
        for pmid in parsed_result['pmids']:
            if pmid in articles_by_pmid:
                cited_articles.append({
                    'pmid': pmid,
                    'title': articles_by_pmid[pmid]['title'],
                    'url': f"https://pubmed.ncbi.nlm.nih.gov/{pmid}/"
                })
        
        # Step 9: Fetch Open Targets traits and persist to txt (best effort)
        open_targets_traits = fetch_and_save_open_targets_traits(
            gene_name, RUNS_DIR, phenotype, synonyms, model=model, temperature=temperature,
            tracker=tracker
        )
        print(f"INFO: Open Targets fetch result: {open_targets_traits}")

        ot_verdict, ot_max_score = _derive_open_targets_verdict(open_targets_traits)

        # Compute OT matching cost (no matcher LLM now)
        def _cost_from_usage(usage_dict):
            if not usage_dict:
                return None
            in_tok = usage_dict.get("input_tokens", 0)
            out_tok = usage_dict.get("output_tokens", 0)
            return tracker.calculate_cost(model, in_tok, out_tok)

        def _aggregate_cost(usages):
            if not usages:
                return None
            total_in = 0
            total_out = 0
            for u in usages:
                if not u:
                    continue
                total_in += u.get("input_tokens", 0)
                total_out += u.get("output_tokens", 0)
            if total_in == 0 and total_out == 0:
                return None
            return tracker.calculate_cost(model, total_in, total_out)

        cost_syn = _aggregate_cost(synonyms_responses)
        cost_novel = _cost_from_usage(novelty_response)
        cost_match = None  # no matcher agent now
        cost_ot_syn = _cost_from_usage(open_targets_traits.get("ot_synonym_selection_usage") if open_targets_traits else None)
        
        total_cost = 0.0
        has_cost = False
        if cost_syn and cost_syn.get("total_cost") is not None:
            total_cost += cost_syn["total_cost"]
            has_cost = True
        if cost_novel and cost_novel.get("total_cost") is not None:
            total_cost += cost_novel["total_cost"]
            has_cost = True
        if cost_match and cost_match.get("total_cost") is not None:
            total_cost += cost_match["total_cost"]
            has_cost = True
        if cost_ot_syn and cost_ot_syn.get("total_cost") is not None:
            total_cost += cost_ot_syn["total_cost"]
            has_cost = True
        if not has_cost:
            total_cost = None

        pubmed_pmids = [a['pmid'] for a in articles]
        response_payload = {
            "gene_name": gene_name,
            "gene_aliases": data_loader.get_aliases_for_gene(gene_name),
            "phenotype": phenotype,
            "synonyms": synonyms,
            "verdict": parsed_result['verdict'],
            "justification": parsed_result['justification'],
            "articles_found": len(articles),
            "cited_articles": cited_articles,
            "open_targets_articles": open_targets_traits.get("articles") if open_targets_traits else [],
            "run_price_total": total_cost,
            "run_price_breakdown": {
                "phenotype_synonyms_agent": cost_syn,
                "novelty_assessment_agent": cost_novel,
                "ot_synonym_selection_agent": cost_ot_syn
            },
            "open_targets_traits": open_targets_traits,
            "open_targets_verdict": ot_verdict,
            "open_targets_max_score": ot_max_score,
            "raw_response": novelty_response.get("text", "")
        }
        response_payload["pubmed_pmids"] = pubmed_pmids

        # Persist run with prompts and params
        persistence_service = RunPersistenceService(RUNS_DIR)
        persistence_service.save_novel_run(
            gene_name, phenotype, synonyms, model, articles,
            novelty_response.get("text", ""), parsed_result,
            pubmed_pmids=pubmed_pmids,
            prompt_templates=prompt_templates,
            parameters=params,
            api_response=response_payload
        )

        return jsonify(response_payload)
        
    except NoAnthropicKeyError as e:
        print(f"ERROR: No Anthropic key - {e}")
        return jsonify({"error": str(e), "code": "no_anthropic_key"}), 401
    except LLMOverloadedError as e:
        error_message = "Anthropic API is currently overloaded. Please try again in a moment."
        print(f"ERROR: {error_message} - {e}")
        return jsonify({"error": error_message}), 503
    except Exception as e:
        error_message = f"An error occurred during novelty assessment: {str(e)}"
        print(f"ERROR: {error_message}")
        return jsonify({"error": error_message}), 500

