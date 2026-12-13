"""
Backend local FastAPI : apercu/preeecoute, traitement par lot et classement audio.
"""

from __future__ import annotations

import os
import platform
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from mutagen.easyid3 import EasyID3
from mutagen.id3 import ID3NoHeaderError
from pydantic import AliasChoices, BaseModel, Field, field_validator
from yt_dlp import YoutubeDL

# --------------------------------------------------------------------------- #
# Configuration (chemins relatifs au dossier du projet)
# --------------------------------------------------------------------------- #
BASE_DIR = Path(__file__).resolve().parent
DOWNLOADS_DIR = BASE_DIR / "downloads"
TEMPLATES_DIR = BASE_DIR / "templates"
STATIC_DIR = BASE_DIR / "static"
APERCU_DIR = Path(tempfile.gettempdir()) / "studio_audio_apercu"
APERCU_TTL_SECONDES = 3600

for d in (DOWNLOADS_DIR, TEMPLATES_DIR, STATIC_DIR, APERCU_DIR):
    d.mkdir(parents=True, exist_ok=True)

MAX_PISTES_PAR_LOT = 50
MAX_TRAITEMENTS_SIMULTANES = 2

# Statuts possibles d'une piste
EN_ATTENTE = "en_attente"
TELECHARGEMENT = "telechargement"
CONVERSION = "conversion"
TERMINE = "termine"
ERREUR = "erreur"

# --------------------------------------------------------------------------- #
# Etat en memoire
# --------------------------------------------------------------------------- #
LOTS: Dict[str, Dict[str, Any]] = {}
APERCU_CACHE: Dict[str, Dict[str, Any]] = {}
VERROU = threading.Lock()
EXECUTEUR = ThreadPoolExecutor(max_workers=MAX_TRAITEMENTS_SIMULTANES)


# --------------------------------------------------------------------------- #
# Modeles de requete
# --------------------------------------------------------------------------- #
class DemandeApercu(BaseModel):
    """Corps de la requete POST /api/apercu."""

    items: List[str] = Field(..., description="URLs ou requetes de recherche")

    @field_validator("items")
    @classmethod
    def _items_valides(cls, v: List[str]) -> List[str]:
        propres = [i.strip() for i in v if i and i.strip()]
        if not propres:
            raise ValueError("La liste de pistes est vide.")
        if len(propres) > MAX_PISTES_PAR_LOT:
            raise ValueError(f"Maximum {MAX_PISTES_PAR_LOT} pistes par lot.")
        return propres


class DemandeLot(BaseModel):
    """Corps de la requete POST /api/traitements."""

    items: List[str] = Field(..., description="URLs ou requetes de recherche de pistes")
    categorie: str = Field(
        default="Général",
        description="Nom de categorie ou mot-cle, ex. 'Rap FR', 'Electro'",
    )
    dossier_perso: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices(
            "dossier_perso",
            "dossier_destination",
            "chemin_destination",
            "destination",
            "output_dir",
        ),
        description="Chemin local complet optionnel, ex. C:\\Users\\...\\Rap_FR",
    )
    bitrate: Literal["128", "192", "320"] = "192"

    @field_validator("bitrate", mode="before")
    @classmethod
    def _bitrate_en_texte(cls, v):
        return str(v)

    @field_validator("items")
    @classmethod
    def _items_valides(cls, v: List[str]) -> List[str]:
        propres = [i.strip() for i in v if i and i.strip()]
        if not propres:
            raise ValueError("La liste de pistes est vide.")
        if len(propres) > MAX_PISTES_PAR_LOT:
            raise ValueError(f"Maximum {MAX_PISTES_PAR_LOT} pistes par lot.")
        return propres

    @field_validator("categorie")
    @classmethod
    def _categorie_valide(cls, v: str) -> str:
        texte = (v or "").strip() or "Général"
        if not nettoyer_nom(texte):
            raise ValueError("Nom de categorie invalide.")
        return texte

    @field_validator("dossier_perso")
    @classmethod
    def _dossier_perso_valide(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        propre = v.strip().strip('"').strip("'")
        return propre or None


class DemandeOuverture(BaseModel):
    """Corps de la requete POST /api/ouvrir-dossier."""

    lot_id: Optional[str] = None
    categorie: Optional[str] = None
    dossier_perso: Optional[str] = Field(
        default=None,
        validation_alias=AliasChoices(
            "dossier_perso",
            "dossier_destination",
            "chemin_destination",
            "destination",
            "output_dir",
        ),
    )


# --------------------------------------------------------------------------- #
# Utilitaires : noms de fichiers, URLs et chemins
# --------------------------------------------------------------------------- #
_CARACTERES_INTERDITS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_BRUIT_TITRE = re.compile(
    r"\s*[\(\[]\s*(official|officiel|lyrics?|paroles|audio|video|vid[eé]o|clip|"
    r"hd|hq|4k|visualizer|music video)[^\)\]]*[\)\]]",
    re.IGNORECASE,
)


def est_url_http(texte: str) -> bool:
    return bool(re.match(r"^https?://", (texte or "").strip(), re.IGNORECASE))


def nettoyer_nom(texte: str, max_len: int = 100) -> str:
    texte = _CARACTERES_INTERDITS.sub(" ", texte or "")
    texte = re.sub(r"\s+", " ", texte).strip(" .")
    return texte[:max_len].strip(" .")


def deduire_artiste_titre(info: Dict[str, Any]) -> tuple[str, str]:
    artiste = info.get("artist") or ""
    if not artiste and isinstance(info.get("artists"), list) and info["artists"]:
        artiste = ", ".join(str(a) for a in info["artists"])
    titre = info.get("track") or ""

    if not (artiste and titre):
        brut = info.get("title") or "Sans titre"
        brut = _BRUIT_TITRE.sub("", brut).strip()
        if " - " in brut:
            a, t = brut.split(" - ", 1)
            artiste = artiste or a
            titre = titre or t
        else:
            artiste = artiste or info.get("uploader") or info.get("channel") or "Inconnu"
            titre = titre or brut

    artiste = re.sub(r"\s*-\s*Topic$", "", artiste, flags=re.IGNORECASE)
    artiste = re.sub(r"VEVO$", "", artiste, flags=re.IGNORECASE)
    return nettoyer_nom(artiste) or "Inconnu", nettoyer_nom(titre) or "Sans titre"


def chemin_unique(chemin: Path) -> Path:
    if not chemin.exists():
        return chemin
    i = 2
    while True:
        candidat = chemin.with_name(f"{chemin.stem} ({i}){chemin.suffix}")
        if not candidat.exists():
            return candidat
        i += 1


def dossier_cible(
    categorie: str,
    dossier_perso: Optional[str] = None,
) -> Path:
    if dossier_perso:
        brut = Path(os.path.expandvars(os.path.expanduser(dossier_perso)))
        if not brut.is_absolute():
            brut = BASE_DIR / brut
        dossier = brut
    else:
        dossier = DOWNLOADS_DIR / nettoyer_nom(categorie)

    return dossier.resolve()


def _formater_duree(secondes: Any) -> Optional[str]:
    try:
        total = int(float(secondes))
    except (TypeError, ValueError):
        return None
    if total < 0:
        return None
    mins, secs = divmod(total, 60)
    heures, mins = divmod(mins, 60)
    if heures:
        return f"{heures}:{mins:02d}:{secs:02d}"
    return f"{mins}:{secs:02d}"


def _nettoyer_apercus_expires(now: float) -> None:
    expires = [k for k, v in APERCU_CACHE.items() if v["exp"] < now]
    for k in expires:
        p = APERCU_CACHE.pop(k, None)
        if p and p.get("path"):
            try:
                Path(p["path"]).unlink(missing_ok=True)
            except OSError:
                pass


def _resoudre_apercu_ligne(entree: str) -> Dict[str, Any]:
    """
    Telecharge l'audio brut dans un fichier temporaire pour permettre la seek/lecture
    dans le navigateur sans creer de MP3 final dans le dossier de destination.
    """
    es_url = est_url_http(entree)
    cible = entree if es_url else f"ytsearch1:{entree}"
    apercu_id = uuid.uuid4().hex[:12]
    fichier_cible = APERCU_DIR / f"{apercu_id}.%(ext)s"

    options = {
        "format": "bestaudio/best",
        "noplaylist": True,
        "outtmpl": str(fichier_cible),
        "quiet": True,
        "no_warnings": True,
        "socket_timeout": 20,
    }

    with YoutubeDL(options) as ydl:
        info = ydl.extract_info(cible, download=True)

    if info and "entries" in info:
        entrees = [e for e in info["entries"] if e]
        if not entrees:
            raise RuntimeError("Aucun resultat trouve sur YouTube.")
        info = entrees[0]

    if not info:
        raise RuntimeError("Impossible de recuperer les informations de la piste.")

    fichiers = [
        f for f in APERCU_DIR.glob(f"{apercu_id}.*")
        if not f.name.endswith(".part")
    ]
    if not fichiers:
        for reste in APERCU_DIR.glob(f"{apercu_id}.*"):
            try:
                reste.unlink(missing_ok=True)
            except OSError:
                pass
        raise RuntimeError("Fichier d'apercu introuvable.")

    chemin_fichier = fichiers[0]
    artiste, titre = deduire_artiste_titre(info)
    url_video = info.get("webpage_url") or info.get("original_url") or (entree if es_url else None)

    with VERROU:
        now = time.time()
        _nettoyer_apercus_expires(now)
        APERCU_CACHE[apercu_id] = {
            "path": str(chemin_fichier),
            "exp": now + APERCU_TTL_SECONDES,
        }

    return {
        "entree_originale": entree,
        "etait_url": es_url,
        "url_resolue": url_video or entree,
        "artiste": artiste,
        "titre": titre,
        "duree": _formater_duree(info.get("duration")),
        "stream_url": f"/api/apercu/{apercu_id}/audio",
        "erreur": None,
    }


# --------------------------------------------------------------------------- #
# Mise a jour et traitement d'une piste
# --------------------------------------------------------------------------- #
def maj_piste(lot_id: str, idx: int, **champs: Any) -> None:
    with VERROU:
        LOTS[lot_id]["pistes"][idx].update(champs)


def ecrire_tags(chemin: Path, artiste: str, titre: str, categorie: str) -> None:
    try:
        tags = EasyID3(str(chemin))
    except ID3NoHeaderError:
        tags = EasyID3()
    tags["artist"] = artiste
    tags["title"] = titre
    tags["genre"] = categorie
    tags.save(str(chemin))


def traiter_piste(lot_id: str, idx: int) -> None:
    with VERROU:
        lot = LOTS[lot_id]
        entree = lot["pistes"][idx]["entree"]
        categorie = lot["categorie"]
        bitrate = lot["bitrate"]
        dossier = Path(lot["dossier"])

    base_tmp = f"tmp_{lot_id}_{idx}"
    try:
        dossier.mkdir(parents=True, exist_ok=True)
        maj_piste(lot_id, idx, statut=TELECHARGEMENT, progression=0)

        cible = entree if est_url_http(entree) else f"ytsearch1:{entree}"

        def hook_telechargement(d: Dict[str, Any]) -> None:
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                if total:
                    pct = round(d.get("downloaded_bytes", 0) / total * 100, 1)
                    maj_piste(lot_id, idx, statut=TELECHARGEMENT, progression=pct)
            elif d.get("status") == "finished":
                maj_piste(lot_id, idx, statut=CONVERSION, progression=100)

        def hook_postprocess(d: Dict[str, Any]) -> None:
            if d.get("status") == "started":
                maj_piste(lot_id, idx, statut=CONVERSION)

        options = {
            "format": "bestaudio/best",
            "noplaylist": True,
            "outtmpl": str(dossier / f"{base_tmp}.%(ext)s"),
            "quiet": True,
            "no_warnings": True,
            "retries": 3,
            "socket_timeout": 30,
            "progress_hooks": [hook_telechargement],
            "postprocessor_hooks": [hook_postprocess],
            "postprocessors": [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": bitrate,
                }
            ],
        }

        with YoutubeDL(options) as ydl:
            info = ydl.extract_info(cible, download=True)
        if info and "entries" in info:
            entrees = [e for e in info["entries"] if e]
            if not entrees:
                raise RuntimeError("Aucun resultat trouve.")
            info = entrees[0]

        mp3_tmp = dossier / f"{base_tmp}.mp3"
        if not mp3_tmp.exists():
            raise RuntimeError("Fichier MP3 introuvable apres conversion (ffmpeg installe ?).")

        artiste, titre = deduire_artiste_titre(info)
        final = chemin_unique(dossier / f"{artiste} - {titre}.mp3")
        mp3_tmp.rename(final)

        try:
            ecrire_tags(final, artiste, titre, categorie)
        except Exception:
            pass

        maj_piste(
            lot_id, idx,
            statut=TERMINE, progression=100, artiste=artiste, titre=titre,
            fichier=final.name, erreur=None,
        )
    except Exception as exc:
        maj_piste(lot_id, idx, statut=ERREUR, erreur=str(exc)[:300])
    finally:
        for reste in dossier.glob(f"{base_tmp}.*"):
            try:
                reste.unlink()
            except OSError:
                pass
        _verifier_fin_lot(lot_id)


def _verifier_fin_lot(lot_id: str) -> None:
    with VERROU:
        lot = LOTS[lot_id]
        if all(p["statut"] in (TERMINE, ERREUR) for p in lot["pistes"]):
            lot["etat"] = "termine"
            lot["fin"] = datetime.now().isoformat(timespec="seconds")


# --------------------------------------------------------------------------- #
# Application FastAPI
# --------------------------------------------------------------------------- #
app = FastAPI(title="Traitement audio local")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/", response_class=HTMLResponse)
def accueil() -> Any:
    index = TEMPLATES_DIR / "index.html"
    if index.exists():
        return FileResponse(index, media_type="text/html")
    return HTMLResponse(
        "<h1>Backend actif</h1><p>Cree <code>templates/index.html</code> pour l'interface.</p>"
    )


@app.get("/api/sante")
def sante() -> Dict[str, Any]:
    return {"ok": True, "ffmpeg": shutil.which("ffmpeg") is not None}


@app.post("/api/apercu")
def preparer_apercu(demande: DemandeApercu) -> Dict[str, Any]:
    """Resout les recherches (et liens) et prepare un fichier temporaire pour la preecoute."""
    resultats: List[Dict[str, Any]] = []
    for ligne in demande.items:
        if est_url_http(ligne):
            resultats.append({
                "entree_originale": ligne,
                "etait_url": True,
                "url_resolue": ligne,
                "artiste": "",
                "titre": ligne,
                "duree": None,
                "stream_url": None,
                "erreur": None,
            })
            continue

        try:
            resultats.append(_resoudre_apercu_ligne(ligne))
        except Exception as exc:
            resultats.append({
                "entree_originale": ligne,
                "etait_url": False,
                "url_resolue": ligne,
                "artiste": "",
                "titre": ligne,
                "duree": None,
                "stream_url": None,
                "erreur": str(exc)[:240],
            })

    return {"resultats": resultats}


@app.get("/api/apercu/{apercu_id}/audio")
def stream_apercu(apercu_id: str) -> FileResponse:
    """Sert le fichier audio temporaire avec support du seek (requetes Range via FileResponse)."""
    with VERROU:
        entree = APERCU_CACHE.get(apercu_id)
        if not entree or entree["exp"] < time.time():
            raise HTTPException(404, "Apercu expire ou introuvable.")
        chemin = Path(entree["path"])

    if not chemin.is_file():
        raise HTTPException(404, "Fichier d'apercu introuvable.")

    ext = chemin.suffix.lower()
    if ext == ".webm":
        mime = "audio/webm"
    elif ext == ".opus":
        mime = "audio/ogg"
    elif ext == ".mp3":
        mime = "audio/mpeg"
    else:
        mime = "audio/mp4"

    return FileResponse(chemin, media_type=mime)


@app.post("/api/traitements")
def lancer_traitement(demande: DemandeLot) -> Dict[str, Any]:
    if shutil.which("ffmpeg") is None:
        raise HTTPException(500, "ffmpeg est introuvable dans le PATH.")

    try:
        dossier = dossier_cible(
            demande.categorie,
            demande.dossier_perso,
        )
    except ValueError as e:
        raise HTTPException(400, str(e))

    lot_id = uuid.uuid4().hex[:12]
    with VERROU:
        LOTS[lot_id] = {
            "id": lot_id,
            "etat": "en_cours",
            "categorie": nettoyer_nom(demande.categorie),
            "dossier_perso": demande.dossier_perso,
            "bitrate": demande.bitrate,
            "dossier": str(dossier),
            "debut": datetime.now().isoformat(timespec="seconds"),
            "fin": None,
            "pistes": [
                {
                    "id": i, "entree": e, "statut": EN_ATTENTE, "progression": 0,
                    "artiste": None, "titre": None, "fichier": None, "erreur": None,
                }
                for i, e in enumerate(demande.items)
            ],
        }
    for i in range(len(demande.items)):
        EXECUTEUR.submit(traiter_piste, lot_id, i)

    return {"lot_id": lot_id, "nb_pistes": len(demande.items)}


def _vue_lot(lot: Dict[str, Any]) -> Dict[str, Any]:
    pistes = lot["pistes"]
    total = len(pistes) or 1
    termines = sum(1 for p in pistes if p["statut"] in (TERMINE, ERREUR))
    globale = round(sum(p["progression"] if p["statut"] != ERREUR else 100 for p in pistes) / total, 1)
    vue = {k: v for k, v in lot.items() if k != "dossier"}
    vue["dossier_cible"] = lot["dossier"]
    vue["dossier_affiche"] = lot["dossier"]
    vue["pistes"] = [dict(p) for p in pistes]
    vue["pistes_terminees"] = termines
    vue["progression_globale"] = globale
    return vue


@app.get("/api/traitements")
def lister_lots() -> List[Dict[str, Any]]:
    with VERROU:
        lots = [_vue_lot(l) for l in LOTS.values()]
    return sorted(lots, key=lambda l: l["debut"], reverse=True)


@app.get("/api/traitements/{lot_id}")
def suivre_progression(lot_id: str) -> Dict[str, Any]:
    with VERROU:
        lot = LOTS.get(lot_id)
        if lot is None:
            raise HTTPException(404, "Lot introuvable.")
        return _vue_lot(lot)


@app.get("/api/pistes/{lot_id}/{piste_id}/audio")
def ecouter_piste(lot_id: str, piste_id: int) -> FileResponse:
    with VERROU:
        lot = LOTS.get(lot_id)
        if lot is None or not (0 <= piste_id < len(lot["pistes"])):
            raise HTTPException(404, "Piste introuvable.")
        piste = lot["pistes"][piste_id]
        if piste["statut"] != TERMINE or not piste["fichier"]:
            raise HTTPException(409, "Piste pas encore terminee.")
        chemin = (Path(lot["dossier"]) / piste["fichier"]).resolve()

    if not chemin.is_file():
        raise HTTPException(404, "Fichier introuvable.")
    return FileResponse(chemin, media_type="audio/mpeg", filename=chemin.name)


@app.post("/api/ouvrir-dossier")
def ouvrir_dossier(demande: DemandeOuverture, request: Request) -> Dict[str, Any]:
    if request.client and request.client.host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(403, "Action reservee a la machine locale.")

    if demande.lot_id:
        with VERROU:
            lot = LOTS.get(demande.lot_id)
            if lot is None:
                raise HTTPException(404, "Lot introuvable.")
            dossier = Path(lot["dossier"])
    elif demande.categorie or demande.dossier_perso:
        try:
            dossier = dossier_cible(
                demande.categorie or "Général",
                demande.dossier_perso,
            )
        except ValueError as e:
            raise HTTPException(400, str(e))
    else:
        dossier = DOWNLOADS_DIR

    dossier.mkdir(parents=True, exist_ok=True)
    systeme = platform.system()
    try:
        if systeme == "Windows":
            os.startfile(str(dossier))  # type: ignore[attr-defined]
        elif systeme == "Darwin":
            subprocess.Popen(["open", str(dossier)])
        else:
            subprocess.Popen(["xdg-open", str(dossier)])
    except Exception as exc:
        raise HTTPException(500, f"Impossible d'ouvrir le dossier : {exc}")

    return {"ouvert": str(dossier)}


@app.post("/api/arreter")
def arreter_serveur() -> Dict[str, bool]:
    """Arrête proprement ce serveur FastAPI."""
    def _stop() -> None:
        time.sleep(0.3)
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Thread(target=_stop, daemon=True).start()
    return {"ok": True}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=False)