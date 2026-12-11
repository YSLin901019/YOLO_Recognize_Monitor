"""資料來源註冊表。新增來源時在 _factories 與 SOURCE_LABELS 各加一行即可。"""

from __future__ import annotations

from pathlib import Path
from typing import Callable

from .base import FrameSource, SourceError
from .bladerf_source import BladeRFSource
from .file_source import IqFileSource, SpectrogramFileSource
from .synthetic import SyntheticSource

__all__ = ["FrameSource", "SourceError", "create_source", "SOURCE_LABELS"]


def _factories(data_dir: Path) -> dict[str, Callable[[dict], FrameSource]]:
    return {
        "bladerf": BladeRFSource,
        "synthetic": SyntheticSource,
        "iq_file": lambda s: IqFileSource(s, data_dir / "iq"),
        "spectrogram_file": lambda s: SpectrogramFileSource(s, data_dir / "spectrogram"),
    }


SOURCE_LABELS = {
    "bladerf": BladeRFSource.label,
    "synthetic": SyntheticSource.label,
    "iq_file": IqFileSource.label,
    "spectrogram_file": SpectrogramFileSource.label,
}


def create_source(settings: dict, data_dir: Path) -> FrameSource:
    kind = settings["source"]["type"]
    factory = _factories(data_dir).get(kind)
    if factory is None:
        raise SourceError(f"未知的資料來源：{kind}")
    return factory(settings)
