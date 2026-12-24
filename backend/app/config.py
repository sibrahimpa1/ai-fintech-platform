"""Application settings, read from environment variables (and an optional .env file)."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from urllib.parse import quote_plus

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BACKEND_DIR / "data"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), extra="ignore")

    app_env: str = "development"  # development | test | production
    company_name: str = "Ledgerline Financial"

    # Database: either a full URL or the parts (the AWS task definition injects parts,
    # with the password coming from the RDS-managed secret).
    database_url: str | None = None
    db_host: str | None = None
    db_port: int = 5432
    db_name: str = "ledgerline"
    db_user: str = "ledgerline"
    db_password: str | None = None

    # Auth
    auth_provider: str = "local"  # local | cognito
    jwt_secret: str | None = None
    jwt_ttl_minutes: int = 60
    cognito_user_pool_id: str | None = None
    cognito_app_client_id: str | None = None
    aws_region: str = "us-east-1"

    # Reverse proxies in front of the API that append to X-Forwarded-For (1 behind an ALB).
    # 0 means the header is client input and is ignored.
    trusted_proxy_hops: int = 0

    # Field-level encryption for Restricted data (SSNs, account numbers)
    field_encryption_key: str | None = None

    # LLM
    llm_provider: str = "auto"  # auto | anthropic | mock
    anthropic_api_key: str | None = None
    anthropic_model: str = "claude-opus-5-5"
    anthropic_effort: str = "medium"

    # RAG
    embedding_model: str = "BAAI/bge-small-en-v1.5"
    model_cache_dir: Path = BACKEND_DIR / ".cache" / "models"
    corpus_dir: Path = DATA_DIR / "corpus"
    retrieval_top_k: int = 5
    # Below this reranker relevance score the assistant says it has no source instead of
    # answering. Tuned on the dev split (make tune).
    min_answer_score: float = -3.25

    # Workflow policy thresholds (mirrors the policies in data/corpus)
    loan_auto_approve_limit: float = 50_000
    invoice_approval_limit: float = 10_000
    fraud_block_score: float = 0.80
    sanctions_match_threshold: float = 0.85
    # Business days an approval stays open before it lapses and the case is evaluated again.
    approval_days: int = 5
    sanctions_approval_days: int = 2

    # A worker renews its lease while it runs; a run whose lease lapsed is resumed elsewhere.
    lease_seconds: int = 45
    recovery_interval_seconds: float = 5
    max_run_attempts: int = 3

    max_body_bytes: int = 256 * 1024
    max_upload_bytes: int = 10 * 1024 * 1024

    seed_demo_data: bool = True
    data_dir: Path = DATA_DIR
    # Where development-only keys are kept when none are configured (never used in production).
    dev_keys_file: Path | None = None
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def sqlalchemy_url(self) -> str:
        if self.database_url:
            url = self.database_url
        elif self.db_host:
            password = quote_plus(self.db_password or "")
            url = f"postgresql://{self.db_user}:{password}@{self.db_host}:{self.db_port}/{self.db_name}"
            if self.is_production:
                url += "?sslmode=require"
        else:
            url = f"sqlite:///{self.data_dir / 'ledgerline.db'}"
        # Use psycopg 3 for Postgres.
        if url.startswith("postgresql://") or url.startswith("postgres://"):
            url = "postgresql+psycopg://" + url.split("://", 1)[1]
        return url

    @property
    def is_postgres(self) -> bool:
        return self.sqlalchemy_url.startswith("postgresql")

    @property
    def llm_mode(self) -> str:
        if self.llm_provider == "auto":
            return "anthropic" if self.anthropic_api_key else "mock"
        return self.llm_provider


@lru_cache
def get_settings() -> Settings:
    return Settings()
