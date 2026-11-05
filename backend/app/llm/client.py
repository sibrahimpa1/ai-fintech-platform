"""One gateway for every LLM call in the platform.

Every call goes through `LLMGateway`, which:
1. masks Restricted data (SSNs, account/card numbers, contact details) in the prompt;
2. calls Claude through LangChain (`ChatAnthropic`) or, without an API key, a deterministic
   offline mock supplied by the caller, so the demo and CI run with no secrets;
3. writes an audit event with the task, model, latency, token usage, the SHA-256 of the
   masked prompt (not the prompt itself) and how many values were masked.

Claude settings: `claude-opus-5-5` with adaptive thinking (the model default) and an
explicit effort level, structured JSON output where the caller passes a schema, and the
server-side refusal fallback, so a safety-classifier decline is retried on Anthropic's
recommended fallback model inside the same request instead of failing the workflow.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections import Counter
from collections.abc import Callable
from functools import lru_cache
from typing import Any

from langchain_core.messages import HumanMessage, SystemMessage
from sqlalchemy.orm import Session

from app.config import get_settings
from app.security import audit
from app.security.pii import mask_text

log = logging.getLogger(__name__)

FALLBACK_BETA = "server-side-fallback-2026-07-01"


class LLMError(RuntimeError):
    pass


@lru_cache
def chat_model(effort: str | None = None, json_schema: str | None = None):
    """A configured ChatAnthropic. Cached per (effort, schema) combination."""
    from langchain_anthropic import ChatAnthropic

    settings = get_settings()
    output_config: dict[str, Any] = {"effort": effort or settings.anthropic_effort}
    if json_schema:
        output_config["format"] = {"type": "json_schema", "schema": json.loads(json_schema)}
    return ChatAnthropic(
        model=settings.anthropic_model,
        api_key=settings.anthropic_api_key,
        max_tokens=16000,
        max_retries=2,
        timeout=120,
        output_config=output_config,
        betas=[FALLBACK_BETA],
        model_kwargs={"fallbacks": "default"},
    )


def _text_of(message) -> str:
    content = message.content
    if isinstance(content, str):
        return content
    return "".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")


class LLMGateway:
    def __init__(self, mode: str | None = None):
        self.mode = mode or get_settings().llm_mode

    @property
    def model_name(self) -> str:
        return get_settings().anthropic_model if self.mode == "anthropic" else "offline-mock"

    def _audit(self, db: Session | None, actor: str, role: str, task: str, prompt: str, masked: Counter,
               started: float, usage: dict, outcome: str = "success", resource_id: str | None = None):
        if db is None:
            return
        audit.record(
            db,
            actor=actor,
            role=role,
            action="llm.call",
            resource_type="llm",
            resource_id=resource_id,
            outcome=outcome,
            details={
                "task": task,
                "provider": self.mode,
                "model": self.model_name,
                "latency_ms": int((time.time() - started) * 1000),
                "prompt_sha256": hashlib.sha256(prompt.encode()).hexdigest(),
                "masked_values": dict(masked),
                "usage": usage,
            },
        )

    def run(
        self,
        *,
        task: str,
        system: str,
        prompt: str,
        mock: Callable[[], Any],
        schema: dict | None = None,
        effort: str | None = None,
        db: Session | None = None,
        actor: str = "system",
        role: str = "system",
        resource_id: str | None = None,
    ) -> Any:
        """Return parsed JSON (when `schema` is given) or text."""
        masked: Counter = Counter()
        safe_prompt = mask_text(prompt, masked)
        started = time.time()

        if self.mode != "anthropic":
            result = mock()
            self._audit(db, actor, role, task, safe_prompt, masked, started, {}, resource_id=resource_id)
            return result

        import anthropic

        model = chat_model(effort, json.dumps(schema, sort_keys=True) if schema else None)
        try:
            response = model.invoke([SystemMessage(system), HumanMessage(safe_prompt)])
        except anthropic.RateLimitError as exc:
            self._audit(db, actor, role, task, safe_prompt, masked, started, {}, "error", resource_id)
            raise LLMError("Claude API rate limit reached") from exc
        except anthropic.APIStatusError as exc:
            self._audit(db, actor, role, task, safe_prompt, masked, started, {}, "error", resource_id)
            raise LLMError(f"Claude API error {exc.status_code}") from exc
        except anthropic.APIConnectionError as exc:
            self._audit(db, actor, role, task, safe_prompt, masked, started, {}, "error", resource_id)
            raise LLMError("Could not reach the Claude API") from exc

        meta = response.response_metadata or {}
        usage = dict(response.usage_metadata or {})
        if meta.get("stop_reason") == "refusal":
            self._audit(db, actor, role, task, safe_prompt, masked, started, usage, "refused", resource_id)
            raise LLMError("The model declined this request")
        self._audit(db, actor, role, task, safe_prompt, masked, started, usage, resource_id=resource_id)

        text = _text_of(response)
        if schema is None:
            return text.strip()
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            log.warning("Unparseable structured output for %s (stop=%s)", task, meta.get("stop_reason"))
            raise LLMError("Model returned invalid JSON") from exc


def gateway() -> LLMGateway:
    return LLMGateway()
