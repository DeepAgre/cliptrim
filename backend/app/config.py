from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")
    cors_origins: str = "http://localhost:5173"
    max_clip_seconds: int = 1800
    max_source_duration: int = 14400
    max_height: int | None = None
    max_workers: int = 2
    job_ttl_seconds: int = 1800
    download_timeout_seconds: int = 300
    storage_dir: str = "/tmp/cliptrim"
    rate_limit_per_minute: int = 10
    max_upload_bytes: int = 524288000
    share_room_ttl_seconds: int = 86400
    share_max_file_bytes: int = 15 * 1024**3
    share_max_room_bytes: int = 15 * 1024**3
    share_max_total_bytes: int = 30 * 1024**3
    share_max_rooms: int = 50

    @property
    def allowed_origins(self) -> list[str]:
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
