import logging
from collections.abc import Generator

from sqlalchemy import Engine, create_engine, inspect, literal, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import get_settings

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


_url = get_settings().database_url
engine = create_engine(_url, connect_args={"check_same_thread": False} if _url.startswith("sqlite") else {})
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def init_database() -> None:
    from app import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    add_missing_columns(engine)


def add_missing_columns(bind: Engine) -> list[str]:
    """Bring tables created by an older version up to date by adding the columns they lack.

    create_all only creates missing tables, so a new column on an existing table needs this. Each missing
    column is added with ALTER TABLE ... ADD COLUMN and, when the model has a plain default, that default
    for the rows already there. Running it again changes nothing. Returns the added "table.column" names.
    """
    existing_tables = set(inspect(bind).get_table_names())
    dialect = bind.dialect
    quote = dialect.identifier_preparer.quote
    added = []
    with bind.begin() as connection:
        for table in Base.metadata.sorted_tables:
            if table.name not in existing_tables:
                continue
            present = {c["name"] for c in inspect(connection).get_columns(table.name)}
            for column in table.columns:
                if column.name in present:
                    continue
                definition = f"{quote(column.name)} {column.type.compile(dialect=dialect)}"
                default = column.default.arg if column.default is not None and column.default.is_scalar else None
                if default is not None:
                    value = literal(default, column.type).compile(dialect=dialect, compile_kwargs={"literal_binds": True})
                    definition += f" DEFAULT {value}"
                    if not column.nullable:
                        definition += " NOT NULL"
                elif not column.nullable:
                    logger.warning("Cannot add column %s.%s: it needs a value and has no default", table.name, column.name)
                    continue
                connection.execute(text(f"ALTER TABLE {quote(table.name)} ADD COLUMN {definition}"))
                added.append(f"{table.name}.{column.name}")
    if added:
        logger.info("Added database columns: %s", ", ".join(added))
    return added


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
