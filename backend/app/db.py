"""SQLAlchemy engine/session plus a vector column that is pgvector on Postgres and JSON elsewhere."""

from __future__ import annotations

from collections.abc import Iterator

from sqlalchemy import JSON, create_engine, event, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.types import TypeDecorator

from app.config import get_settings

EMBEDDING_DIM = 384


class Base(DeclarativeBase):
    pass


class EmbeddingVector(TypeDecorator):
    """pgvector `vector(384)` on Postgres (indexed similarity search), JSON list on SQLite."""

    impl = JSON
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            from pgvector.sqlalchemy import Vector

            return dialect.type_descriptor(Vector(EMBEDDING_DIM))
        return dialect.type_descriptor(JSON())

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        return [float(x) for x in value]

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return [float(x) for x in value]


_engine: Engine | None = None
_SessionLocal: sessionmaker | None = None


def get_engine() -> Engine:
    global _engine, _SessionLocal
    if _engine is None:
        settings = get_settings()
        url = settings.sqlalchemy_url
        if url.startswith("sqlite"):
            settings.data_dir.mkdir(parents=True, exist_ok=True)
            _engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": 20})

            @event.listens_for(_engine, "connect")
            def _sqlite_pragmas(dbapi_conn, _):  # pragma: no cover - trivial
                cur = dbapi_conn.cursor()
                cur.execute("PRAGMA journal_mode=WAL")
                cur.execute("PRAGMA foreign_keys=ON")
                cur.close()
        else:
            _engine = create_engine(url, pool_pre_ping=True, pool_size=10, max_overflow=10)
        _SessionLocal = sessionmaker(bind=_engine, expire_on_commit=False)
    return _engine


def reset_engine() -> None:
    """Used by tests to point the app at a fresh database."""
    global _engine, _SessionLocal
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _SessionLocal = None


def SessionLocal() -> Session:
    get_engine()
    assert _SessionLocal is not None
    return _SessionLocal()


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _upgrade(conn) -> None:
    """Bring an older database up to the current models.

    Additive only: missing nullable columns and missing indexes. Anything that would rewrite or
    drop data is not done here."""
    existing = inspect(conn)
    tables = set(existing.get_table_names())
    backfill_cases = False
    for table in Base.metadata.sorted_tables:
        if table.name not in tables:
            continue
        have = {c["name"] for c in existing.get_columns(table.name)}
        for column in table.columns:
            if column.name in have:
                continue
            if not column.nullable:
                raise RuntimeError(f"{table.name}.{column.name} needs a manual migration (NOT NULL)")
            ddl_type = column.type.compile(conn.dialect)
            conn.execute(text(f'ALTER TABLE {table.name} ADD COLUMN {column.name} {ddl_type}'))
            if column.unique:
                conn.execute(text(f"CREATE UNIQUE INDEX IF NOT EXISTS uq_{table.name}_{column.name} "
                                  f"ON {table.name} ({column.name})"))
            backfill_cases |= (table.name, column.name) == ("workflow_runs", "case_key")
    if backfill_cases:  # the newest run of each case keeps the claim on it
        conn.execute(text(
            "UPDATE workflow_runs SET case_key = workflow || ':' || subject_id WHERE id IN ("
            " SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY workflow, subject_id"
            " ORDER BY created_at DESC, id) AS n FROM workflow_runs) ranked WHERE n = 1)"))


def init_db() -> None:
    from app import models  # noqa: F401  (register tables)

    engine = get_engine()
    with engine.begin() as conn:
        if engine.dialect.name == "postgresql":
            # Replicas start together; only one may change the schema at a time.
            conn.execute(text("SELECT pg_advisory_xact_lock(724000)"))
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        _upgrade(conn)
        Base.metadata.create_all(conn)
    if engine.dialect.name == "postgresql":
        with engine.begin() as conn:
            conn.execute(
                text(
                    "CREATE INDEX IF NOT EXISTS ix_chunks_embedding_hnsw ON chunks "
                    "USING hnsw (embedding vector_cosine_ops)"
                )
            )
