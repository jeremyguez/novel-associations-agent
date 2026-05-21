"""LLM service for making calls to the Anthropic API.

The Anthropic client is created lazily so the key can be entered at runtime via
the in-app settings modal (which writes to a local .env). Callers that try to
run a new analysis without a key will receive `NoAnthropicKeyError`.
"""
import os
import time
from typing import Optional, Dict, Any

import anthropic

from config import LLM_MAX_RETRIES, LLM_INITIAL_DELAY
from services.token_tracker import get_tracker

VERBOSE_MODE = False


class LLMOverloadedError(Exception):
    """Raised when the LLM API is overloaded after exhausting retries."""
    pass


class NoAnthropicKeyError(Exception):
    """Raised when an Anthropic API key is required but not configured."""
    pass


def _build_client() -> anthropic.Anthropic:
    """Build a fresh Anthropic client using the current ANTHROPIC_API_KEY env var."""
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key or len(api_key) < 10:
        raise NoAnthropicKeyError(
            "No Anthropic API key configured. Add one in the Settings modal "
            "or set ANTHROPIC_API_KEY in your .env file."
        )
    return anthropic.Anthropic(api_key=api_key)


def call_llm(
    prompt: str,
    model: str = "claude-haiku-4-5",
    temperature: float = 0.0,
    agent_name: Optional[str] = None,
) -> Optional[str]:
    """Call the Anthropic API and return the text response only."""
    result = call_llm_with_usage(prompt, model, temperature, agent_name)
    return result.get("text") if result else None


def call_llm_with_usage(
    prompt: str,
    model: str = "claude-haiku-4-5",
    temperature: float = 0.0,
    agent_name: Optional[str] = None,
) -> Dict[str, Any]:
    """Call the Anthropic API and return both text and token usage.

    Returns a dict with keys: 'text', 'input_tokens', 'output_tokens'.
    Raises NoAnthropicKeyError if no key is configured.
    Raises LLMOverloadedError if the API is overloaded after retries.
    """
    client = _build_client()

    max_retries = LLM_MAX_RETRIES
    delay = LLM_INITIAL_DELAY

    for attempt in range(max_retries):
        try:
            if VERBOSE_MODE:
                print(f"INFO: Sending request to LLM (model: {model}, temp: {temperature}, "
                      f"attempt: {attempt + 1}/{max_retries})...")
            message = client.messages.create(
                model=model,
                max_tokens=4096,
                temperature=temperature,
                messages=[{"role": "user", "content": prompt}]
            )

            input_tokens = message.usage.input_tokens if hasattr(message, 'usage') else 0
            output_tokens = message.usage.output_tokens if hasattr(message, 'usage') else 0

            if agent_name:
                tracker = get_tracker()
                tracker.record(agent_name, model, input_tokens, output_tokens)

            return {
                "text": message.content[0].text,
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
            }

        except anthropic.APIStatusError as e:
            if e.status_code in [529, 500, 503]:
                print(f"WARNING: LLM API returned status {e.status_code}. "
                      f"Retrying in {delay} seconds...")
                if attempt < max_retries - 1:
                    time.sleep(delay)
                    delay *= 2
                else:
                    raise LLMOverloadedError(
                        f"LLM API call failed after {max_retries} attempts. Last error: {e}"
                    )
            else:
                raise

        except Exception as e:
            print(f"ERROR: An unexpected error occurred during LLM API call: {e}")
            raise

    return {"text": None, "input_tokens": 0, "output_tokens": 0}
