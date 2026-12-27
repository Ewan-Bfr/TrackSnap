# TrackSnap

Application web locale (FastAPI + HTML/CSS/JS) pour pré-écouter, télécharger en MP3, tagger (ID3) et classer des lots audio en local sur `http://127.0.0.1:8000`.

## Prérequis
1. **Python 3.10+** (sur Windows, pense à cocher *Add Python to PATH* lors de l'installation).
2. **FFmpeg** installé et accessible dans le `PATH` système (`winget install Gyan.FFmpeg` sur Windows).

## Installation et lancement rapide
1. Installe les dépendances Python :
   ```powershell
   pip install -r requirements.txt
   ```
2. Lance l'application :
   - **Lancement direct** : `python app.py`
   - **Lancement silencieux (Windows)** : double-clique sur `TrackSnap.vbs`
3. L'interface s'ouvre dans ton navigateur sur `http://127.0.0.1:8000`.
