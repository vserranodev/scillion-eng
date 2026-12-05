from pathlib import Path
from fastapi import APIRouter
from fastapi.responses import FileResponse

router = APIRouter(prefix="/deck", tags=["deck"])

_HTML_PATH = Path(__file__).parent / "scillion_promo_video.html"

@router.get("/", summary="get_deck", operation_id="get_deck")
def deck():
    return FileResponse(_HTML_PATH, media_type="text/html")
