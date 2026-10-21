from pydantic import BaseModel


class ExportInfo(BaseModel):
    """How the Policy MIS export splits into files for the current filters."""
    total: int  # policies matching the filters
    cap: int  # rows per export file
    parts: int  # files needed (download each with ?part=N)
