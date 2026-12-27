"""
Backend local FastAPI : apercu/preeecoute, traitement par lot et classement audio.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
import os
import platform
import re
import shutil
import signal
import socket
import subprocess
import sys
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
# Configuration (chemins relatifs au dossier du projet ou de l'executable)
# --------------------------------------------------------------------------- #
if getattr(sys, "frozen", False):
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
    if sys.platform == "darwin":
        BASE_DIR = Path.home() / "Library" / "Application Support" / "TrackSnap"
    else:
        BASE_DIR = Path(sys.executable).resolve().parent
else:
    BASE_DIR = Path(__file__).resolve().parent
    RESOURCE_DIR = BASE_DIR

DOWNLOADS_DIR = BASE_DIR / "downloads"
TEMPLATES_DIR = RESOURCE_DIR / "templates"
STATIC_DIR = RESOURCE_DIR / "static"
APERCU_DIR = Path(tempfile.gettempdir()) / "tracksnap_apercu"
TMP_DL_DIR = Path(tempfile.gettempdir()) / "tracksnap_tmp"
APERCU_TTL_SECONDES = 3600

for d in (DOWNLOADS_DIR, APERCU_DIR, TMP_DL_DIR):
    d.mkdir(parents=True, exist_ok=True)
if not getattr(sys, "frozen", False):
    for d in (TEMPLATES_DIR, STATIC_DIR):
        d.mkdir(parents=True, exist_ok=True)

MAX_PISTES_PAR_LOT = 50
MAX_TRAITEMENTS_SIMULTANES = 2

# Statuts possibles d'une piste
EN_ATTENTE = "en_attente"
TELECHARGEMENT = "telechargement"
CONVERSION = "conversion"
TERMINE = "termine"
ERREUR = "erreur"
ANNULE = "annule"

STATUTS_ACTIFS = (EN_ATTENTE, TELECHARGEMENT, CONVERSION)
STATUTS_FINAUX = (TERMINE, ERREUR, ANNULE)


class TelechargementAnnule(Exception):
    """Levee lorsqu'un lot est annule par l'utilisateur."""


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
        return _valider_dossier_perso(v)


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

    @field_validator("dossier_perso")
    @classmethod
    def _dossier_perso_valide(cls, v: Optional[str]) -> Optional[str]:
        return _valider_dossier_perso(v)


def _valider_dossier_perso(v: Optional[str]) -> Optional[str]:
    if v is None:
        return None
    propre = v.strip().strip('"').strip("'")
    if not propre:
        return None
    if any(ord(c) < 32 for c in propre):
        raise ValueError("Chemin de dossier invalide (caracteres de controle interdits).")
    return propre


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
        if any(ord(c) < 32 for c in dossier_perso):
            raise ValueError("Chemin de dossier invalide.")
        brut = Path(os.path.expandvars(os.path.expanduser(dossier_perso)))
        if not brut.is_absolute():
            brut = BASE_DIR / brut
        dossier = brut.resolve()
    else:
        nom_cat = nettoyer_nom(categorie) or "Général"
        dossier = (DOWNLOADS_DIR / nom_cat).resolve()

    if dossier.exists() and not dossier.is_dir():
        raise ValueError("Le chemin specifie existe deja et n'est pas un dossier.")
    return dossier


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


def _purger_dossier(dossier: Path) -> None:
    if not dossier.exists():
        return
    for item in dossier.iterdir():
        try:
            if item.is_file() or item.is_symlink():
                item.unlink(missing_ok=True)
        except OSError:
            pass


def _verifier_client_local(request: Request) -> None:
    if request.client and request.client.host not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(403, "Action reservee a la machine locale.")


def _trouver_ffmpeg() -> Optional[str]:
    nom = "ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"
    candidats = [
        RESOURCE_DIR / nom,
        BASE_DIR / nom,
    ]
    if sys.platform == "darwin":
        candidats.extend([
            Path("/opt/homebrew/bin/ffmpeg"),
            Path("/usr/local/bin/ffmpeg"),
        ])
    for c in candidats:
        if c.is_file():
            return str(c)
    return shutil.which("ffmpeg")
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
        lot = LOTS.get(lot_id)
        if lot and 0 <= idx < len(lot["pistes"]):
            lot["pistes"][idx].update(champs)


def est_annule(lot_id: str) -> bool:
    with VERROU:
        lot = LOTS.get(lot_id)
        if not lot:
            return True
        return bool(lot.get("annule"))


def _nettoyer_fichiers_temporaires(dossier: Path, prefixe: str) -> None:
    if not dossier.exists():
        return
    for reste in dossier.glob(f"{prefixe}*"):
        try:
            reste.unlink(missing_ok=True)
        except OSError:
            pass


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
        lot = LOTS.get(lot_id)
        if not lot or not (0 <= idx < len(lot["pistes"])):
            return
        piste = lot["pistes"][idx]
        if lot.get("annule") or piste["statut"] == ANNULE:
            piste["statut"] = ANNULE
            piste["progression"] = 0
            piste["erreur"] = None
            _verifier_fin_lot(lot_id)
            return
        entree = piste["entree"]
        categorie = lot["categorie"]
        bitrate = lot["bitrate"]
        dossier = Path(lot["dossier"])
        piste["statut"] = TELECHARGEMENT
        piste["progression"] = 0
        piste["erreur"] = None

    base_tmp = f"tmp_{lot_id}_{idx}"
    try:
        if est_annule(lot_id):
            raise TelechargementAnnule()

        dossier.mkdir(parents=True, exist_ok=True)
        cible = entree if est_url_http(entree) else f"ytsearch1:{entree}"

        def hook_telechargement(d: Dict[str, Any]) -> None:
            if est_annule(lot_id):
                raise TelechargementAnnule()
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                if total:
                    pct = round(d.get("downloaded_bytes", 0) / total * 100, 1)
                    maj_piste(lot_id, idx, statut=TELECHARGEMENT, progression=pct)
            elif d.get("status") == "finished":
                maj_piste(lot_id, idx, statut=CONVERSION, progression=100)

        def hook_postprocess(d: Dict[str, Any]) -> None:
            if est_annule(lot_id):
                raise TelechargementAnnule()
            if d.get("status") == "started":
                maj_piste(lot_id, idx, statut=CONVERSION)

        ffmpeg_bin = _trouver_ffmpeg()
        options = {
            "format": "bestaudio/best",
            "noplaylist": True,
            "outtmpl": str(TMP_DL_DIR / f"{base_tmp}.%(ext)s"),
            "quiet": True,
            "no_warnings": True,
            "retries": 2,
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
        if ffmpeg_bin:
            options["ffmpeg_location"] = ffmpeg_bin

        with YoutubeDL(options) as ydl:
            info = ydl.extract_info(cible, download=True)

        if est_annule(lot_id):
            raise TelechargementAnnule()

        if info and "entries" in info:
            entrees = [e for e in info["entries"] if e]
            if not entrees:
                raise RuntimeError("Aucun resultat trouve.")
            info = entrees[0]

        mp3_tmp = TMP_DL_DIR / f"{base_tmp}.mp3"
        if not mp3_tmp.exists():
            raise RuntimeError("Fichier MP3 introuvable apres conversion (ffmpeg installe ?).")

        artiste, titre = deduire_artiste_titre(info)
        try:
            ecrire_tags(mp3_tmp, artiste, titre, categorie)
        except Exception:
            pass

        with VERROU:
            lot = LOTS.get(lot_id)
            if not lot or lot.get("annule"):
                raise TelechargementAnnule()
            final = chemin_unique(dossier / f"{artiste} - {titre}.mp3")
            shutil.move(str(mp3_tmp), str(final))

        maj_piste(
            lot_id,
            idx,
            statut=TERMINE,
            progression=100,
            artiste=artiste,
            titre=titre,
            fichier=final.name,
            erreur=None,
        )
    except TelechargementAnnule:
        _nettoyer_fichiers_temporaires(TMP_DL_DIR, base_tmp)
        maj_piste(lot_id, idx, statut=ANNULE, progression=0, erreur=None)
    except Exception as exc:
        _nettoyer_fichiers_temporaires(TMP_DL_DIR, base_tmp)
        if est_annule(lot_id):
            maj_piste(lot_id, idx, statut=ANNULE, progression=0, erreur=None)
        else:
            maj_piste(lot_id, idx, statut=ERREUR, erreur=str(exc)[:300])
    finally:
        _nettoyer_fichiers_temporaires(TMP_DL_DIR, base_tmp)
        _verifier_fin_lot(lot_id)


def _verifier_fin_lot(lot_id: str) -> None:
    with VERROU:
        lot = LOTS.get(lot_id)
        if not lot:
            return
        if all(p["statut"] in STATUTS_FINAUX for p in lot["pistes"]):
            lot["etat"] = "annule" if lot.get("annule") else "termine"
            lot["fin"] = datetime.now().isoformat(timespec="seconds")


@asynccontextmanager
async def _lifespan(_: FastAPI):
    _purger_dossier(APERCU_DIR)
    _purger_dossier(TMP_DL_DIR)
    try:
        yield
    finally:
        with VERROU:
            for lot in LOTS.values():
                if lot.get("etat") == "en_cours":
                    lot["annule"] = True
        EXECUTEUR.shutdown(wait=False, cancel_futures=True)
        _purger_dossier(APERCU_DIR)
        _purger_dossier(TMP_DL_DIR)


# --------------------------------------------------------------------------- #
# Application FastAPI
# --------------------------------------------------------------------------- #
app = FastAPI(title="TrackSnap", lifespan=_lifespan)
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
    ffmpeg_bin = _trouver_ffmpeg()
    return {
        "ok": True,
        "ffmpeg": ffmpeg_bin is not None,
        "ffmpeg_detail": None if ffmpeg_bin else "ffmpeg est introuvable (ni embarque, ni dans le PATH).",
    }


@app.post("/api/apercu")
def preparer_apercu(demande: DemandeApercu) -> Dict[str, Any]:
    """Resout les recherches et liens en parallele et prepare un fichier temporaire pour la preecoute."""
    def _tache(ligne: str) -> Dict[str, Any]:
        try:
            return _resoudre_apercu_ligne(ligne)
        except Exception as exc:
            return {
                "entree_originale": ligne,
                "etait_url": est_url_http(ligne),
                "url_resolue": ligne,
                "artiste": "",
                "titre": ligne,
                "duree": None,
                "stream_url": None,
                "erreur": str(exc)[:240],
            }

    nb_workers = min(4, max(1, len(demande.items)))
    with ThreadPoolExecutor(max_workers=nb_workers) as pool:
        resultats = list(pool.map(_tache, demande.items))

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
    if _trouver_ffmpeg() is None:
        raise HTTPException(500, "ffmpeg est introuvable (ni embarque, ni dans le PATH).")

    try:
        dossier = dossier_cible(
            demande.categorie,
            demande.dossier_perso,
        )
        dossier.mkdir(parents=True, exist_ok=True)
    except (ValueError, OSError) as e:
        raise HTTPException(400, f"Dossier de destination invalide : {e}")

    lot_id = uuid.uuid4().hex[:12]
    with VERROU:
        LOTS[lot_id] = {
            "id": lot_id,
            "etat": "en_cours",
            "annule": False,
            "categorie": nettoyer_nom(demande.categorie),
            "dossier_perso": demande.dossier_perso,
            "bitrate": demande.bitrate,
            "dossier": str(dossier),
            "debut": datetime.now().isoformat(timespec="seconds"),
            "fin": None,
            "pistes": [
                {
                    "id": i,
                    "entree": e,
                    "statut": EN_ATTENTE,
                    "progression": 0,
                    "artiste": None,
                    "titre": None,
                    "fichier": None,
                    "erreur": None,
                }
                for i, e in enumerate(demande.items)
            ],
        }
    for i in range(len(demande.items)):
        EXECUTEUR.submit(traiter_piste, lot_id, i)

    return {"lot_id": lot_id, "nb_pistes": len(demande.items)}


@app.post("/api/traitements/{lot_id}/annuler")
def annuler_lot(lot_id: str) -> Dict[str, Any]:
    """Annule un lot en cours, nettoie les fichiers partiels et marque les pistes restantes comme annulees."""
    prefixes_a_nettoyer: List[str] = []
    with VERROU:
        lot = LOTS.get(lot_id)
        if lot is None:
            raise HTTPException(404, "Lot introuvable.")
        lot["annule"] = True
        lot["etat"] = "annule"
        lot["fin"] = datetime.now().isoformat(timespec="seconds")
        for idx, p in enumerate(lot["pistes"]):
            if p["statut"] in (EN_ATTENTE, TELECHARGEMENT, CONVERSION):
                p["statut"] = ANNULE
                p["progression"] = 0
                p["erreur"] = None
                prefixes_a_nettoyer.append(f"tmp_{lot_id}_{idx}")

    for prefixe in prefixes_a_nettoyer:
        _nettoyer_fichiers_temporaires(TMP_DL_DIR, prefixe)

    return {"ok": True, "lot_id": lot_id, "etat": "annule"}


@app.post("/api/traitements/{lot_id}/relancer-echecs")
def relancer_echecs(lot_id: str) -> Dict[str, Any]:
    """Relance uniquement les pistes en erreur du lot sans retoucher aux pistes deja terminees."""
    if _trouver_ffmpeg() is None:
        raise HTTPException(500, "ffmpeg est introuvable (ni embarque, ni dans le PATH).")

    with VERROU:
        lot = LOTS.get(lot_id)
        if lot is None:
            raise HTTPException(404, "Lot introuvable.")
        if lot.get("etat") == "en_cours":
            raise HTTPException(409, "Le lot est encore en cours de traitement.")

        indices_erreur = [
            i for i, p in enumerate(lot["pistes"]) if p["statut"] == ERREUR
        ]
        if not indices_erreur:
            raise HTTPException(400, "Aucune piste en erreur a relancer.")

        lot["annule"] = False
        lot["etat"] = "en_cours"
        lot["fin"] = None
        for idx in indices_erreur:
            lot["pistes"][idx].update({
                "statut": EN_ATTENTE,
                "progression": 0,
                "erreur": None,
            })

    for idx in indices_erreur:
        EXECUTEUR.submit(traiter_piste, lot_id, idx)

    return {"ok": True, "lot_id": lot_id, "nb_relances": len(indices_erreur)}


def _vue_lot(lot: Dict[str, Any]) -> Dict[str, Any]:
    pistes = lot["pistes"]
    total = len(pistes) or 1
    nb_ok = sum(1 for p in pistes if p["statut"] == TERMINE)
    nb_erreurs = sum(1 for p in pistes if p["statut"] == ERREUR)
    nb_annules = sum(1 for p in pistes if p["statut"] == ANNULE)
    termines = sum(1 for p in pistes if p["statut"] in STATUTS_FINAUX)
    globale = round(
        sum(
            100.0 if p["statut"] == TERMINE else (p["progression"] if p["statut"] in (TELECHARGEMENT, CONVERSION) else 0.0)
            for p in pistes
        )
        / total,
        1,
    )
    vue = {k: v for k, v in lot.items() if k != "dossier"}
    vue["dossier_cible"] = lot["dossier"]
    vue["dossier_affiche"] = lot["dossier"]
    vue["pistes"] = [dict(p) for p in pistes]
    vue["pistes_terminees"] = termines
    vue["nb_ok"] = nb_ok
    vue["nb_erreurs"] = nb_erreurs
    vue["nb_annules"] = nb_annules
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
    _verifier_client_local(request)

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


@app.post("/api/choisir-dossier")
def choisir_dossier(request: Request) -> Dict[str, Optional[str]]:
    """Ouvre un selecteur de dossier natif au premier plan sur la machine locale."""
    _verifier_client_local(request)

    if platform.system() == "Windows":
        ps_script = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "Add-Type -AssemblyName System.Drawing; "
            "$owner = New-Object System.Windows.Forms.Form; "
            "$owner.TopMost = $true; "
            "$owner.ShowInTaskbar = $false; "
            "$owner.FormBorderStyle = 'None'; "
            "$owner.Opacity = 0; "
            "$owner.Size = New-Object System.Drawing.Size(1, 1); "
            "$owner.StartPosition = 'Manual'; "
            "$owner.Location = New-Object System.Drawing.Point(0, 0); "
            "$owner.Show(); "
            "$owner.Activate(); "
            "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "$d.Description = 'Choisir un dossier de destination'; "
            "$d.UseDescriptionForTitle = $true; "
            "$res = $d.ShowDialog($owner); "
            "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }; "
            "$d.Dispose(); "
            "$owner.Close(); "
            "$owner.Dispose()"
        )
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            res = subprocess.run(
                ["powershell", "-NoProfile", "-STA", "-Command", ps_script],
                capture_output=True,
                text=True,
                timeout=120,
                creationflags=creationflags,
            )
        except Exception as exc:
            raise HTTPException(500, f"Impossible d'ouvrir le selecteur de dossier : {exc}")

        if res.returncode != 0:
            detail = (res.stderr or "").strip() or "Erreur PowerShell."
            raise HTTPException(500, f"Selecteur de dossier en echec : {detail[:200]}")

        chemin = (res.stdout or "").strip() or None
        return {"chemin": chemin}

    if sys.platform == "darwin":
        try:
            res = subprocess.run(
                [
                    "osascript",
                    "-e",
                    'POSIX path of (choose folder with prompt "Choisir un dossier de destination")',
                ],
                capture_output=True,
                text=True,
                timeout=120,
            )
        except Exception as exc:
            raise HTTPException(500, f"Impossible d'ouvrir le selecteur macOS : {exc}")

        if res.returncode != 0:
            err = (res.stderr or "").strip()
            if "-128" in err or "User canceled" in err:
                return {"chemin": None}
            raise HTTPException(500, f"Selecteur macOS en echec : {err[:200] or 'erreur inconnue'}")

        chemin = (res.stdout or "").strip().rstrip("/") or None
        return {"chemin": chemin}

    try:
        import tkinter as tk
        from tkinter import filedialog

        racine = tk.Tk()
        racine.withdraw()
        racine.attributes("-topmost", True)
        racine.lift()
        racine.focus_force()
        chemin = filedialog.askdirectory(
            parent=racine,
            title="Choisir un dossier de destination",
        ) or None
        racine.destroy()
        return {"chemin": chemin}
    except Exception as exc:
        raise HTTPException(501, f"Selecteur de dossier indisponible : {exc}")


@app.post("/api/arreter")
def arreter_serveur(request: Request) -> Dict[str, bool]:
    """Arrête proprement ce serveur FastAPI."""
    _verifier_client_local(request)

    def _stop() -> None:
        time.sleep(0.3)
        with VERROU:
            for lot in LOTS.values():
                if lot.get("etat") == "en_cours":
                    lot["annule"] = True
        EXECUTEUR.shutdown(wait=False, cancel_futures=True)
        os.kill(os.getpid(), signal.SIGTERM)

    threading.Thread(target=_stop, daemon=True).start()
    return {"ok": True}


def _port_est_actif(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.4):
            return True
    except OSError:
        return False


if __name__ == "__main__":
    import webbrowser
    import uvicorn

    host = "127.0.0.1"
    port = 8000
    url = f"http://{host}:{port}"

    if _port_est_actif(host, port):
        try:
            webbrowser.open(url)
        except Exception:
            pass
        sys.exit(0)

    def _ouvrir_navigateur() -> None:
        time.sleep(1.2)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=_ouvrir_navigateur, daemon=True).start()
    uvicorn.run(app, host=host, port=port, reload=False)

