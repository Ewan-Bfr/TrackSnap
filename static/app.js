/* ==========================================================================
   Studio Audio Local : logique de l'interface (JavaScript vanilla)
   ========================================================================== */

(() => {
  'use strict';

  const CLE_REGLAGES = 'studioAudio.reglages.v1';
  const CLE_DERNIER_LOT = 'studioAudio.dernierLot';
  const CLE_BROUILLON = 'studioAudio.brouillon.v1';

  const BITRATES = ['128', '192', '320'];
  const MAX_PISTES_PAR_LOT = 50;
  const MAX_FAVORIS = 20;
  const MAX_RACCOURCIS = 30;
  const INTERVALLE_SUIVI_MS = 1000;
  const ECHECS_CONSECUTIFS_MAX = 5;

  const LIBELLES_STATUT = {
    en_attente: 'en attente',
    telechargement: 'téléchargement',
    conversion: 'conversion',
    termine: 'terminé',
    erreur: 'erreur',
    annule: 'annulé',
  };

  const LIBELLES_ETAT_LOT = {
    en_cours: 'en cours',
    termine: 'terminé',
    annule: 'annulé',
  };

  const PRESETS_ACCENT = [
    { nom: 'Bleu', hex: '#7c9cff' },
    { nom: 'Violet', hex: '#a78bfa' },
    { nom: 'Rose', hex: '#ff6fb5' },
    { nom: 'Corail', hex: '#ff7a6b' },
    { nom: 'Ambre', hex: '#ffb454' },
    { nom: 'Vert', hex: '#4ade80' },
    { nom: 'Turquoise', hex: '#2dd4bf' },
    { nom: 'Cyan', hex: '#38bdf8' },
  ];

  const REGLAGES_DEFAUT = Object.freeze({
    accent: '#7c9cff',
    blur: 24,
    transparence: 12,
    halos: 60,
    bitrate: '192',
    favoris: [],
    raccourcis: [],
  });

  const $ = (id) => document.getElementById(id);

  const el = {
    btnPerso: $('btn-personnaliser'),
    btnArreter: $('btn-arreter-appli'),
    etatArret: $('etat-arret'),
    alerteSante: $('alerte-sante'),

    form: $('formulaire-lot'),
    items: $('items'),
    btnPreparer: $('btn-preparer'),
    zonePreparation: $('zone-preparation'),
    preparationResume: $('preparation-resume'),
    btnMasquerPreparation: $('btn-masquer-preparation'),
    btnViderPreparation: $('btn-vider-preparation'),
    listePreparation: $('liste-preparation'),

    categorie: $('categorie'),
    rapides: $('categories-rapides'),
    bitrate: $('bitrate'),
    btnLancer: $('btn-lancer'),
    msgForm: $('message-formulaire'),
    raccourciNom: $('raccourci-nom'),
    destination: $('dossier-destination'),
    btnParcourirDest: $('btn-parcourir-destination'),
    btnRaccourci: $('btn-enregistrer-raccourci'),
    statutDestination: $('statut-destination'),

    zoneSuivi: $('zone-suivi'),
    selectHistorique: $('select-historique-lots'),
    btnAnnulerLot: $('btn-annuler-lot'),
    btnRelancerEchecs: $('btn-relancer-echecs'),
    lotId: $('lot-id'),
    lotEtat: $('lot-etat'),
    lotCompteur: $('lot-compteur'),
    lotDossier: $('lot-dossier'),
    progGlobale: $('progression-globale'),
    progTexte: $('progression-texte'),
    bilanLot: $('bilan-lot'),
    listePistes: $('liste-pistes'),
    modelePiste: $('modele-piste'),
    zoneTermines: $('zone-termines'),
    resumeTermines: $('resume-termines'),
    listeTermines: $('liste-termines'),
    modelePisteTerminee: $('modele-piste-terminee'),

    fondModal: $('fond-modal'),
    dialog: $('panneau-perso'),
    btnFermerPerso: $('btn-fermer-perso'),
    persoAccent: $('perso-accent'),
    persoBlur: $('perso-blur'),
    sortieBlur: $('sortie-blur'),
    persoTransparence: $('perso-transparence'),
    sortieTransparence: $('sortie-transparence'),
    persoHalos: $('perso-halos'),
    sortieHalos: $('sortie-halos'),
    persoBitrate: $('perso-bitrate'),
    persoRaccMot: $('perso-raccourci-mot'),
    persoRaccChemin: $('perso-raccourci-chemin'),
    btnParcourirRacc: $('btn-parcourir-raccourci'),
    btnAjouterRaccourci: $('btn-ajouter-raccourci'),
    msgRaccourci: $('perso-message-raccourci'),
    persoRaccListe: $('perso-liste-raccourcis'),
    btnReinitialiser: $('btn-reinitialiser-perso'),
  };

  const dyn = {
    presets: null,
    notifZone: null,
    notifBoite: null,
    notifTexte: null,
  };

  /* ------------------------------------------------------------------------
     Utilitaires
     ------------------------------------------------------------------------ */
  function nombreBorne(valeur, min, max, defaut) {
    const n = Number(valeur);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : defaut;
  }

  function hexVersRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return { rouge: (n >> 16) & 255, vert: (n >> 8) & 255, bleu: n & 255 };
  }

  const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;

  function definirTexte(noeud, texte) {
    if (noeud && noeud.textContent !== texte) noeud.textContent = texte;
  }

  function estUrlHttp(texte) {
    return /^https?:\/\/\S+/i.test(String(texte || '').trim());
  }

  function lireStockage(cle) {
    try {
      return window.localStorage.getItem(cle);
    } catch (_) {
      return null;
    }
  }

  function ecrireStockage(cle, valeur) {
    try {
      if (valeur === null) window.localStorage.removeItem(cle);
      else window.localStorage.setItem(cle, valeur);
    } catch (_) {}
  }

  const prefereMoinsDeMouvement = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  async function requete(url, options = {}) {
    const entetes = { Accept: 'application/json' };
    if (options.body !== undefined) entetes['Content-Type'] = 'application/json';

    let reponse;
    try {
      reponse = await fetch(url, { ...options, headers: { ...entetes, ...(options.headers || {}) } });
    } catch (_) {
      const err = new Error("Impossible de joindre le serveur local. Vérifie qu'il est bien lancé.");
      err.status = 0;
      throw err;
    }

    let donnees = null;
    const texte = await reponse.text();
    if (texte) {
      try {
        donnees = JSON.parse(texte);
      } catch (_) {
        donnees = null;
      }
    }

    if (!reponse.ok) {
      const err = new Error(extraireErreur(donnees, reponse));
      err.status = reponse.status;
      throw err;
    }
    return donnees;
  }

  function extraireErreur(donnees, reponse) {
    const detail = donnees && donnees.detail;
    if (typeof detail === 'string' && detail) return detail;
    if (Array.isArray(detail) && detail.length) {
      return detail
        .map((d) => {
          const msg = String((d && d.msg) || 'Valeur invalide').replace(/^Value error,\s*/i, '');
          const champ = Array.isArray(d && d.loc)
            ? d.loc.filter((x) => typeof x === 'string' && x !== 'body').pop()
            : '';
          return champ ? `${champ} : ${msg}` : msg;
        })
        .join(' · ');
    }
    return `Erreur du serveur (code ${reponse.status}).`;
  }

  /* ------------------------------------------------------------------------
     Messages & notifications
     ------------------------------------------------------------------------ */
  let minuterieMessageForm = null;
  let minuterieNotif = null;

  function messageFormulaire(texte, type = 'info', origine = '') {
    window.clearTimeout(minuterieMessageForm);
    el.msgForm.textContent = texte;
    el.msgForm.className = `message ${type}`;
    el.msgForm.dataset.origine = origine;
    el.msgForm.hidden = false;
    if (type !== 'erreur') {
      minuterieMessageForm = window.setTimeout(masquerMessageFormulaire, 8000);
    }
  }

  function masquerMessageFormulaire() {
    window.clearTimeout(minuterieMessageForm);
    el.msgForm.hidden = true;
    el.msgForm.textContent = '';
    el.msgForm.dataset.origine = '';
  }

  function initialiserNotification() {
    const zone = document.createElement('div');
    zone.id = 'notification';
    zone.setAttribute('role', 'status');
    zone.setAttribute('aria-live', 'polite');
    zone.setAttribute('aria-atomic', 'true');
    Object.assign(zone.style, {
      position: 'fixed',
      left: '14px',
      right: '14px',
      bottom: '20px',
      zIndex: '60',
      display: 'flex',
      justifyContent: 'center',
      pointerEvents: 'none',
    });

    const boite = document.createElement('div');
    boite.hidden = true;
    boite.title = 'Cliquer pour fermer';
    Object.assign(boite.style, {
      pointerEvents: 'auto',
      maxWidth: '560px',
      borderRadius: '16px',
      background: 'rgba(10, 10, 16, 0.92)',
      boxShadow: '0 20px 50px -12px rgba(0, 0, 0, 0.7)',
      cursor: 'pointer',
    });
    boite.style.setProperty('-webkit-backdrop-filter', 'blur(16px)');
    boite.style.setProperty('backdrop-filter', 'blur(16px)');

    const texte = document.createElement('p');
    texte.style.margin = '0';

    boite.append(texte);
    zone.append(boite);
    document.body.append(zone);
    boite.addEventListener('click', masquerNotification);

    dyn.notifZone = zone;
    dyn.notifBoite = boite;
    dyn.notifTexte = texte;
  }

  function notifier(texte, type = 'info') {
    window.clearTimeout(minuterieNotif);
    dyn.notifTexte.className = `message ${type}`;
    dyn.notifTexte.textContent = texte;
    dyn.notifBoite.hidden = false;
    minuterieNotif = window.setTimeout(masquerNotification, type === 'erreur' ? 10000 : 6000);
  }

  function masquerNotification() {
    window.clearTimeout(minuterieNotif);
    dyn.notifBoite.hidden = true;
  }

  /* ------------------------------------------------------------------------
     Réglages & thèmes
     ------------------------------------------------------------------------ */
  let reglages = copierReglages(REGLAGES_DEFAUT);

  function copierReglages(source) {
    return {
      ...source,
      favoris: [...source.favoris],
      raccourcis: source.raccourcis.map((r) => ({ ...r })),
    };
  }

  function nettoyerCategorie(texte) {
    return String(texte || '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100)
      .replace(/[ .]+$/, '')
      .trim();
  }

  function nettoyerListeFavoris(liste) {
    const vus = new Set();
    const resultat = [];
    for (const brut of liste) {
      const nom = nettoyerCategorie(brut);
      const cle = nom.toLocaleLowerCase('fr');
      if (nom && !vus.has(cle)) {
        vus.add(cle);
        resultat.push(nom);
      }
      if (resultat.length >= MAX_FAVORIS) break;
    }
    return resultat;
  }

  function nettoyerMotCle(texte) {
    return String(texte || '')
      .replace(/[\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)
      .trim();
  }

  function nettoyerChemin(texte) {
    return String(texte || '')
      .replace(/[\u0000-\u001f]/g, '')
      .trim()
      .replace(/^["']+|["']+$/g, '')
      .trim()
      .slice(0, 500);
  }

  function ressembleACheminComplet(chemin) {
    return /^([a-zA-Z]:[\\/]|\\\\|\/|~([\\/]|$)|%[^%\s]+%|\$[A-Za-z_])/.test(chemin);
  }

  function cleMotCle(texte) {
    return String(texte || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLocaleLowerCase('fr');
  }

  function nettoyerListeRaccourcis(liste) {
    const vus = new Set();
    const resultat = [];
    for (const brut of liste) {
      if (!brut || typeof brut !== 'object') continue;
      const mot = nettoyerMotCle(brut.mot);
      const chemin = nettoyerChemin(brut.chemin);
      const cle = cleMotCle(mot);
      if (!mot || !ressembleACheminComplet(chemin) || vus.has(cle)) continue;
      vus.add(cle);
      resultat.push({ mot, chemin });
      if (resultat.length >= MAX_RACCOURCIS) break;
    }
    return resultat;
  }

  function normaliserReglages(brut) {
    const r = copierReglages(REGLAGES_DEFAUT);
    if (!brut || typeof brut !== 'object') return r;

    if (typeof brut.accent === 'string' && /^#[0-9a-f]{6}$/i.test(brut.accent)) {
      r.accent = brut.accent.toLowerCase();
    }
    r.blur = nombreBorne(brut.blur, 0, 60, r.blur);
    r.transparence = nombreBorne(brut.transparence, 2, 40, r.transparence);
    r.halos = nombreBorne(brut.halos, 0, 100, r.halos);
    if (BITRATES.includes(String(brut.bitrate))) r.bitrate = String(brut.bitrate);
    if (Array.isArray(brut.favoris)) r.favoris = nettoyerListeFavoris(brut.favoris);
    if (Array.isArray(brut.raccourcis)) r.raccourcis = nettoyerListeRaccourcis(brut.raccourcis);
    return r;
  }

  function chargerReglages() {
    const brut = lireStockage(CLE_REGLAGES);
    if (!brut) return copierReglages(REGLAGES_DEFAUT);
    try {
      return normaliserReglages(JSON.parse(brut));
    } catch (_) {
      return copierReglages(REGLAGES_DEFAUT);
    }
  }

  function sauvegarderReglages() {
    ecrireStockage(CLE_REGLAGES, JSON.stringify(reglages));
  }

  function appliquerStyles() {
    const racine = document.documentElement.style;
    const { rouge, vert, bleu } = hexVersRgb(reglages.accent);
    const opacite = reglages.transparence / 100;

    racine.setProperty('--accent-color', reglages.accent);
    racine.setProperty('--accent-glow', `rgba(${rouge}, ${vert}, ${bleu}, 0.45)`);
    racine.setProperty('--glass-blur', `${reglages.blur}px`);
    racine.setProperty('--glass-bg', `rgba(255, 255, 255, ${opacite.toFixed(2)})`);
    racine.setProperty('--glass-border', `rgba(255, 255, 255, ${(0.1 + opacite * 0.35).toFixed(2)})`);
    racine.setProperty('--halo-opacity', (reglages.halos / 100).toFixed(2));
  }

  function majReglages(changement) {
    reglages = { ...reglages, ...changement };
    appliquerStyles();
    majSortiesCurseurs();
    majPresetsAccent();
    sauvegarderReglages();
  }

  function majSortiesCurseurs() {
    definirTexte(el.sortieBlur, `${reglages.blur} px`);
    definirTexte(el.sortieTransparence, `${reglages.transparence} %`);
    definirTexte(el.sortieHalos, `${reglages.halos} %`);
  }

  function synchroniserControlesPanneau() {
    el.persoAccent.value = reglages.accent;
    el.persoBlur.value = String(reglages.blur);
    el.persoTransparence.value = String(reglages.transparence);
    el.persoHalos.value = String(reglages.halos);
    el.persoBitrate.value = reglages.bitrate;
    majSortiesCurseurs();
    majPresetsAccent();
  }

  /* ------------------------------------------------------------------------
     Catégories & raccourcis
     ------------------------------------------------------------------------ */
  function rendreCategories() {
    const vus = new Set();
    const toutes = [];
    for (const r of reglages.raccourcis) {
      const cle = cleMotCle(r.mot);
      if (cle && !vus.has(cle)) {
        vus.add(cle);
        toutes.push(r.mot);
      }
    }

    const boutons = toutes.map((nom) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = nom;
      b.dataset.categorie = nom;
      b.setAttribute('aria-pressed', 'false');
      const raccourci = trouverRaccourci(nom);
      if (raccourci) b.title = `Dossier lié : ${raccourci.chemin}`;
      b.addEventListener('click', () => choisirCategorie(nom));
      return b;
    });
    el.rapides.replaceChildren(...boutons);

    const options = (toutes.length ? toutes : ['Général']).map((nom) => {
      const o = document.createElement('option');
      o.value = nom;
      o.textContent = nom;
      return o;
    });
    const valeurAvant = el.categorie.value;
    el.categorie.replaceChildren(...options);
    if (valeurAvant && [...el.categorie.options].some((o) => o.value === valeurAvant)) {
      el.categorie.value = valeurAvant;
    }

    majPuceActive();
  }

  function majPuceActive() {
    const saisie = el.categorie.value.trim().toLocaleLowerCase('fr');
    el.rapides.querySelectorAll('button').forEach((b) => {
      const actif = saisie !== '' && b.dataset.categorie.toLocaleLowerCase('fr') === saisie;
      b.setAttribute('aria-pressed', actif ? 'true' : 'false');
    });
  }

  function choisirCategorie(nom) {
    el.categorie.value = nom;
    el.categorie.dispatchEvent(new Event('change', { bubbles: true }));
    el.categorie.focus();
  }

  /* ------------------------------------------------------------------------
     Raccourcis de dossiers & destination
     ------------------------------------------------------------------------ */
  let destinationAuto = null;

  function messageRaccourci(texte, erreur = false) {
    el.msgRaccourci.textContent = texte;
    el.msgRaccourci.style.color = erreur ? '#ffb3bf' : '';
    el.msgRaccourci.hidden = !texte;
  }

  function statutDestination(texte, erreur = false) {
    el.statutDestination.textContent = texte;
    el.statutDestination.style.color = erreur ? '#ffb3bf' : '';
    el.statutDestination.hidden = !texte;
  }

  function trouverRaccourci(mot) {
    const cle = cleMotCle(mot);
    if (!cle) return undefined;
    return reglages.raccourcis.find((r) => cleMotCle(r.mot) === cle);
  }

  function memeChemin(a, b) {
    const normaliser = (c) => String(c).trim().replace(/[\\/]+$/, '').toLocaleLowerCase('fr');
    return normaliser(a) === normaliser(b);
  }

  function majPuceRaccourciActive() {
    majPuceActive();
  }

  function rendreRaccourcis() {
    const lignes = reglages.raccourcis.map((r, index) => {
      const li = document.createElement('li');
      li.style.maxWidth = '100%';

      const libelle = document.createElement('span');
      libelle.style.minWidth = '0';
      libelle.style.overflowWrap = 'anywhere';
      const mot = document.createElement('strong');
      mot.textContent = r.mot;
      libelle.append(mot, document.createTextNode(` → ${r.chemin}`));

      const retirer = document.createElement('button');
      retirer.type = 'button';
      retirer.textContent = '✕';
      retirer.title = `Supprimer le raccourci « ${r.mot} »`;
      retirer.setAttribute('aria-label', `Supprimer le raccourci ${r.mot}`);
      retirer.addEventListener('click', () => supprimerRaccourci(index));

      li.append(libelle, retirer);
      return li;
    });
    el.persoRaccListe.replaceChildren(...lignes);

    rendreCategories();
  }

  function appliquerRaccourci(raccourci, depuisClic) {
    el.destination.value = raccourci.chemin;

    let lie = true;
    if (depuisClic) {
      if (!el.categorie.value.trim()) {
        el.categorie.value = raccourci.mot;
        majPuceActive();
      } else {
        lie = cleMotCle(el.categorie.value) === cleMotCle(raccourci.mot);
      }
    }
    destinationAuto = lie ? raccourci.mot : null;

    majPuceRaccourciActive();
    statutDestination(`Raccourci « ${raccourci.mot} » appliqué.`);
    effacerValidation();
  }

  function resoudreMotCleDestination() {
    const saisie = nettoyerChemin(el.destination.value);
    if (!saisie || ressembleACheminComplet(saisie)) return false;
    const raccourci = trouverRaccourci(saisie);
    if (!raccourci) return false;
    appliquerRaccourci(raccourci, true);
    return true;
  }

  function synchroniserDepuisCategorie() {
    const raccourci = trouverRaccourci(el.categorie.value);
    const champ = el.destination.value.trim();

    if (raccourci) {
      if (champ === '' || destinationAuto !== null) {
        appliquerRaccourci(raccourci, false);
      } else if (!memeChemin(champ, raccourci.chemin)) {
        statutDestination(
          `Un raccourci « ${raccourci.mot} » existe : clique dessus pour remplacer le dossier saisi.`
        );
      }
    } else if (destinationAuto !== null) {
      el.destination.value = '';
      destinationAuto = null;
      statutDestination('');
      majPuceRaccourciActive();
    } else {
      statutDestination('');
    }
  }

  function enregistrerRaccourci(mot, chemin) {
    const existant = trouverRaccourci(mot);
    if (existant) {
      majReglages({
        raccourcis: reglages.raccourcis.map((r) => (r === existant ? { mot, chemin } : r)),
      });
      rendreRaccourcis();
      return { ok: true, message: `Raccourci « ${mot} » mis à jour.` };
    }
    if (reglages.raccourcis.length >= MAX_RACCOURCIS) {
      return {
        ok: false,
        message: `Maximum ${MAX_RACCOURCIS} raccourcis : supprime-en un avant d'en ajouter.`,
      };
    }
    majReglages({ raccourcis: [...reglages.raccourcis, { mot, chemin }] });
    rendreRaccourcis();
    return { ok: true, message: `Raccourci « ${mot} » enregistré.` };
  }

  function memoriserDepuisFormulaire() {
    resoudreMotCleDestination();
    const mot = nettoyerMotCle(
      (el.raccourciNom && el.raccourciNom.value) || el.categorie.value
    );
    const chemin = nettoyerChemin(el.destination.value);

    if (!mot) {
      statutDestination("Saisis un nom de catégorie pour ce raccourci.", true);
      if (el.raccourciNom) el.raccourciNom.focus();
      return;
    }
    if (!chemin || !ressembleACheminComplet(chemin)) {
      statutDestination(
        'Saisis ou choisis le chemin complet du dossier (ex. C:\\Users\\Nom\\Music\\Rap_FR).',
        true
      );
      el.destination.focus();
      return;
    }

    const resultat = enregistrerRaccourci(mot, chemin);
    if (!resultat.ok) {
      statutDestination(resultat.message, true);
      return;
    }
    el.categorie.value = mot;
    destinationAuto = mot;
    if (el.raccourciNom) el.raccourciNom.value = '';
    majPuceActive();
    synchroniserDepuisCategorie();
    sauvegarderBrouillon();
    statutDestination(resultat.message);
    notifier(resultat.message, 'succes');
  }

  function ajouterRaccourciDepuisPanneau() {
    const mot = nettoyerMotCle(el.persoRaccMot.value);
    const chemin = nettoyerChemin(el.persoRaccChemin.value);

    if (!mot) {
      messageRaccourci('Saisis un mot-clé (ex. Rap FR).', true);
      el.persoRaccMot.focus();
      return;
    }
    if (!chemin || !ressembleACheminComplet(chemin)) {
      messageRaccourci('Saisis un chemin complet (ex. C:\\Users\\Nom\\Music\\Rap_FR).', true);
      el.persoRaccChemin.focus();
      return;
    }

    const resultat = enregistrerRaccourci(mot, chemin);
    if (!resultat.ok) {
      messageRaccourci(resultat.message, true);
      return;
    }
    el.persoRaccMot.value = '';
    el.persoRaccChemin.value = '';
    messageRaccourci(resultat.message);
    el.persoRaccMot.focus();
    synchroniserDepuisCategorie();
  }

  function supprimerRaccourci(index) {
    const raccourci = reglages.raccourcis[index];
    if (!raccourci) return;

    majReglages({ raccourcis: reglages.raccourcis.filter((_, i) => i !== index) });
    if (destinationAuto !== null && cleMotCle(destinationAuto) === cleMotCle(raccourci.mot)) {
      destinationAuto = null;
    }
    rendreRaccourcis();
    messageRaccourci(`Raccourci « ${raccourci.mot} » supprimé.`);

    const suivants = el.persoRaccListe.querySelectorAll('button');
    if (suivants.length) suivants[Math.min(index, suivants.length - 1)].focus();
    else el.persoRaccMot.focus();
  }

  function reinitialiserEtatDestination() {
    destinationAuto = null;
    statutDestination('');
    majPuceRaccourciActive();
  }

  function brancherDestination() {
    el.destination.addEventListener('input', () => {
      destinationAuto = null;
      statutDestination('');
      majPuceRaccourciActive();
    });
    el.destination.addEventListener('change', () => {
      resoudreMotCleDestination();
    });
    el.destination.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' && resoudreMotCleDestination()) evt.preventDefault();
    });

    el.categorie.addEventListener('change', () => {
      majPuceActive();
      synchroniserDepuisCategorie();
      sauvegarderBrouillon();
    });
    el.btnRaccourci.addEventListener('click', memoriserDepuisFormulaire);
  }

  /* ------------------------------------------------------------------------
     Panneau de personnalisation
     ------------------------------------------------------------------------ */
  function initialiserPanneau() {
    const champAccent = el.persoAccent.closest('.champ');
    const conteneur = document.createElement('div');
    conteneur.className = 'puces';
    conteneur.setAttribute('role', 'group');
    conteneur.setAttribute('aria-label', "Couleurs d'accentuation prédéfinies");

    PRESETS_ACCENT.forEach((preset) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.couleur = preset.hex;
      b.setAttribute('aria-pressed', 'false');

      const pastille = document.createElement('span');
      pastille.setAttribute('aria-hidden', 'true');
      Object.assign(pastille.style, {
        display: 'inline-block',
        width: '10px',
        height: '10px',
        borderRadius: '50%',
        background: preset.hex,
        boxShadow: `0 0 8px ${preset.hex}`,
      });

      b.append(pastille, document.createTextNode(preset.nom));
      b.addEventListener('click', () => {
        majReglages({ accent: preset.hex });
        el.persoAccent.value = preset.hex;
      });
      conteneur.append(b);
    });

    const bloc = document.createElement('div');
    bloc.className = 'champ';
    bloc.append(conteneur);
    champAccent.insertAdjacentElement('afterend', bloc);
    dyn.presets = conteneur;
  }

  function majPresetsAccent() {
    if (!dyn.presets) return;
    dyn.presets.querySelectorAll('button').forEach((b) => {
      b.setAttribute('aria-pressed', b.dataset.couleur === reglages.accent ? 'true' : 'false');
    });
  }

  function ouvrirPanneau() {
    if (!el.dialog) return;
    messageRaccourci('');
    if (typeof el.dialog.showModal === 'function') {
      try {
        if (!el.dialog.open) el.dialog.showModal();
        return;
      } catch (_) {}
    }
    el.dialog.setAttribute('open', '');
    if (el.fondModal) el.fondModal.hidden = false;
  }

  function fermerPanneau() {
    if (typeof el.dialog.close === 'function') {
      if (el.dialog.open) el.dialog.close();
    } else {
      el.dialog.removeAttribute('open');
    }
    el.fondModal.hidden = true;
    el.btnPerso.focus();
  }

  function reinitialiserReglages() {
    const confirme = window.confirm(
      'Réinitialiser tous les réglages (apparence, valeurs par défaut et catégories favorites) ?'
    );
    if (!confirme) return;

    reglages = copierReglages(REGLAGES_DEFAUT);
    appliquerStyles();
    sauvegarderReglages();
    synchroniserControlesPanneau();
    rendreCategories();
    rendreRaccourcis();
    reinitialiserEtatDestination();
    appliquerValeursParDefautAuFormulaire();
    messageRaccourci('Réglages réinitialisés.');
  }

  function brancherPanneau() {
    if (!el.btnPerso || !el.dialog) return;
    el.btnPerso.addEventListener('click', ouvrirPanneau);
    el.btnFermerPerso.addEventListener('click', fermerPanneau);
    el.fondModal.addEventListener('click', fermerPanneau);
    el.dialog.addEventListener('close', () => {
      el.fondModal.hidden = true;
    });

    el.dialog.addEventListener('click', (evt) => {
      if (evt.target !== el.dialog) return;
      const zone = el.dialog.getBoundingClientRect();
      const dehors =
        evt.clientX < zone.left ||
        evt.clientX > zone.right ||
        evt.clientY < zone.top ||
        evt.clientY > zone.bottom;
      if (dehors) fermerPanneau();
    });

    el.persoAccent.addEventListener('input', () => {
      majReglages({ accent: el.persoAccent.value.toLowerCase() });
    });

    el.persoBlur.addEventListener('input', () => {
      majReglages({ blur: nombreBorne(el.persoBlur.value, 0, 60, reglages.blur) });
    });
    el.persoTransparence.addEventListener('input', () => {
      majReglages({ transparence: nombreBorne(el.persoTransparence.value, 2, 40, reglages.transparence) });
    });
    el.persoHalos.addEventListener('input', () => {
      majReglages({ halos: nombreBorne(el.persoHalos.value, 0, 100, reglages.halos) });
    });

    el.persoBitrate.addEventListener('change', () => {
      const valeur = BITRATES.includes(el.persoBitrate.value) ? el.persoBitrate.value : reglages.bitrate;
      majReglages({ bitrate: valeur });
      el.bitrate.value = valeur;
    });

    el.btnAjouterRaccourci.addEventListener('click', ajouterRaccourciDepuisPanneau);
    [el.persoRaccMot, el.persoRaccChemin].forEach((champ) => {
      champ.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          evt.preventDefault();
          ajouterRaccourciDepuisPanneau();
        }
      });
      champ.addEventListener('input', () => messageRaccourci(''));
    });

    el.btnReinitialiser.addEventListener('click', reinitialiserReglages);
  }

  /* ------------------------------------------------------------------------
     Brouillon du formulaire & vérification santé
     ------------------------------------------------------------------------ */
  function sauvegarderBrouillon() {
    ecrireStockage(
      CLE_BROUILLON,
      JSON.stringify({
        items: el.items.value,
        categorie: el.categorie.value,
        destination: el.destination.value,
      })
    );
  }

  function restaurerBrouillon() {
    const brut = lireStockage(CLE_BROUILLON);
    if (brut) {
      try {
        const b = JSON.parse(brut);
        if (b && typeof b === 'object') {
          if (typeof b.items === 'string') el.items.value = b.items;
          if (
            typeof b.categorie === 'string' &&
            [...el.categorie.options].some((o) => o.value === b.categorie)
          ) {
            el.categorie.value = b.categorie;
          }
          if (typeof b.destination === 'string') el.destination.value = b.destination;
        }
      } catch (_) {}
    }
    majPuceActive();
    if (!el.destination.value.trim()) synchroniserDepuisCategorie();
  }

  async function verifierSante() {
    if (!el.alerteSante) return;
    try {
      const sante = await requete('/api/sante');
      if (sante && sante.ffmpeg === false) {
        el.alerteSante.textContent =
          "FFmpeg est introuvable dans le PATH : la conversion en MP3 échouera tant qu'il n'est pas installé.";
        el.alerteSante.hidden = false;
      } else {
        el.alerteSante.hidden = true;
      }
    } catch (_) {}
  }

  function stopperAutresAudios(sourceAudio) {
    document.querySelectorAll('audio').forEach((a) => {
      if (a !== sourceAudio && !a.paused) a.pause();
    });
  }

  async function choisirDossierPourChamp(champ, bouton, afficherErreur) {
    if (!champ || !bouton) return;
    bouton.disabled = true;
    const texteOriginal = bouton.textContent;
    bouton.textContent = '…';
    if (afficherErreur) afficherErreur('');
    try {
      const res = await requete('/api/choisir-dossier', { method: 'POST' });
      if (!res || typeof res !== 'object') {
        throw new Error('Réponse invalide du sélecteur de dossier.');
      }
      if (res.chemin) {
        champ.value = res.chemin;
        champ.dispatchEvent(new Event('input', { bubbles: true }));
        notifier(`Dossier sélectionné : ${res.chemin}`, 'info');
      }
    } catch (err) {
      const msg = err.message || "Impossible d'ouvrir le sélecteur de dossier.";
      if (afficherErreur) afficherErreur(msg);
      notifier(msg, 'erreur');
    } finally {
      bouton.disabled = false;
      bouton.textContent = texteOriginal;
    }
  }

  /* ------------------------------------------------------------------------
     Pré-écoute (uniquement avant téléchargement)
     ------------------------------------------------------------------------ */
  let preparationPistes = [];
  let preparationActive = false;

  function synchroniserTextareaDepuisPreparation() {
    if (!preparationActive) return;
    el.items.value = preparationPistes.map((p) => p.entree).join('\n');
    sauvegarderBrouillon();
  }

  function masquerPreparation() {
    el.zonePreparation.hidden = true;
  }

  function fermerPreparation() {
    preparationActive = false;
    preparationPistes = [];
    el.listePreparation.replaceChildren();
    el.zonePreparation.hidden = true;
  }

  function rendrePreparation() {
    if (!preparationActive) {
      el.zonePreparation.hidden = true;
      return;
    }

    el.zonePreparation.hidden = false;
    const recherches = preparationPistes.filter((p) => !p.etaitUrl).length;
    definirTexte(
      el.preparationResume,
      `${pluriel(preparationPistes.length, 'piste')} prête${preparationPistes.length > 1 ? 's' : ''} (${recherches} recherche${recherches > 1 ? 's' : ''} vérifiée${recherches > 1 ? 's' : ''}). Pré-écoute uniquement avant téléchargement.`
    );

    const noeuds = preparationPistes.map((piste, index) => {
      const li = document.createElement('li');
      li.className = 'prep-item prep-item-compact';

      const entete = document.createElement('div');
      entete.className = 'prep-haut';

      const infos = document.createElement('div');
      infos.className = 'prep-infos';

      const titre = document.createElement('p');
      titre.className = 'prep-titre';
      titre.textContent = piste.titre || piste.entree;

      const meta = document.createElement('p');
      meta.className = 'prep-meta';
      const partiesMeta = [];
      if (piste.artiste) partiesMeta.push(piste.artiste);
      if (piste.duree) partiesMeta.push(piste.duree);
      if (piste.erreur) partiesMeta.push(`Erreur : ${piste.erreur}`);
      else if (piste.urlResolue && piste.urlResolue !== piste.entree) partiesMeta.push(piste.urlResolue);
      meta.textContent = partiesMeta.join(' · ') || piste.entree;

      infos.append(titre, meta);

      const actions = document.createElement('div');
      actions.className = 'prep-actions';

      let audioEl = null;
      if (piste.streamUrl && !piste.erreur) {
        const btnEcouter = document.createElement('button');
        btnEcouter.type = 'button';
        btnEcouter.className = 'bouton bouton-secondaire bouton-petit';
        btnEcouter.textContent = '▶ Écouter';
        btnEcouter.addEventListener('click', () => {
          if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.className = 'piste-audio';
            audioEl.controls = true;
            audioEl.preload = 'auto';
            audioEl.src = piste.streamUrl;
            audioEl.addEventListener('play', () => {
              btnEcouter.textContent = '⏸ Pause';
            });
            audioEl.addEventListener('pause', () => {
              btnEcouter.textContent = '▶ Écouter';
            });
            audioEl.addEventListener('ended', () => {
              btnEcouter.textContent = '▶ Écouter';
            });
            li.insertBefore(audioEl, champRemplacement);
          }
          if (audioEl.paused) {
            stopperAutresAudios(audioEl);
            audioEl.play().catch(() => {});
          } else {
            audioEl.pause();
          }
        });
        actions.append(btnEcouter);
      }

      const champRemplacement = document.createElement('div');
      champRemplacement.className = 'prep-edit';
      champRemplacement.hidden = !piste.erreur;

      const btnModifier = document.createElement('button');
      btnModifier.type = 'button';
      btnModifier.className = 'bouton bouton-secondaire bouton-petit';
      btnModifier.textContent = 'Modifier';
      btnModifier.addEventListener('click', () => {
        champRemplacement.hidden = !champRemplacement.hidden;
        if (!champRemplacement.hidden) inputRemplacement.focus();
      });

      const btnRetirer = document.createElement('button');
      btnRetirer.type = 'button';
      btnRetirer.className = 'bouton bouton-secondaire bouton-petit';
      btnRetirer.textContent = '✕';
      btnRetirer.title = 'Retirer cette piste';
      btnRetirer.setAttribute('aria-label', `Retirer la piste ${index + 1}`);
      btnRetirer.addEventListener('click', () => {
        preparationPistes.splice(index, 1);
        synchroniserTextareaDepuisPreparation();
        if (!preparationPistes.length) {
          fermerPreparation();
          return;
        }
        rendrePreparation();
      });

      actions.append(btnModifier, btnRetirer);
      entete.append(infos, actions);
      li.append(entete);

      const inputRemplacement = document.createElement('input');
      inputRemplacement.type = 'text';
      inputRemplacement.value = piste.entree;
      inputRemplacement.placeholder = 'Coller une URL ou une requête de remplacement…';
      inputRemplacement.setAttribute('aria-label', `Remplacer la piste ${index + 1}`);

      const btnAppliquer = document.createElement('button');
      btnAppliquer.type = 'button';
      btnAppliquer.className = 'bouton bouton-secondaire bouton-petit';
      btnAppliquer.textContent = 'Remplacer';
      btnAppliquer.addEventListener('click', async () => {
        const nouvelleValeur = inputRemplacement.value.trim();
        if (!nouvelleValeur) return;
        btnAppliquer.disabled = true;
        inputRemplacement.disabled = true;
        btnAppliquer.textContent = 'Préparation…';
        try {
          const data = await requete('/api/apercu', {
            method: 'POST',
            body: JSON.stringify({ items: [nouvelleValeur] }),
          });
          const r = Array.isArray(data && data.resultats) && data.resultats[0];
          if (r) {
            preparationPistes[index] = {
              entree: r.entree_originale || nouvelleValeur,
              etaitUrl: Boolean(r.etait_url),
              urlResolue: r.url_resolue || r.entree_originale || nouvelleValeur,
              artiste: r.artiste || '',
              titre: r.titre || r.entree_originale || nouvelleValeur,
              duree: r.duree || null,
              streamUrl: r.stream_url || null,
              erreur: r.erreur || null,
            };
          }
          synchroniserTextareaDepuisPreparation();
          rendrePreparation();
        } catch (err) {
          notifier(err.message || 'Impossible de préparer le son de remplacement.', 'erreur');
          btnAppliquer.disabled = false;
          inputRemplacement.disabled = false;
          btnAppliquer.textContent = 'Remplacer';
        }
      });

      champRemplacement.append(inputRemplacement, btnAppliquer);
      li.append(champRemplacement);

      return li;
    });

    el.listePreparation.replaceChildren(...noeuds);
  }

  async function preparerApercu() {
    masquerMessageFormulaire();
    const lignes = lireItems();
    if (!lignes.length) {
      messageFormulaire('Saisis au moins une piste (URL ou recherche) avant de préparer.', 'erreur', 'items');
      el.items.focus();
      return;
    }
    if (lignes.length > MAX_PISTES_PAR_LOT) {
      messageFormulaire(`Maximum ${MAX_PISTES_PAR_LOT} pistes par lot.`, 'erreur', 'items');
      el.items.focus();
      return;
    }

    el.btnPreparer.disabled = true;
    const texteOriginal = el.btnPreparer.textContent;
    el.btnPreparer.textContent = 'Préparation…';

    try {
      const data = await requete('/api/apercu', {
        method: 'POST',
        body: JSON.stringify({ items: lignes }),
      });
      const resultats = Array.isArray(data && data.resultats) ? data.resultats : [];
      preparationPistes = resultats.map((r) => ({
        entree: r.entree_originale || '',
        etaitUrl: Boolean(r.etait_url),
        urlResolue: r.url_resolue || r.entree_originale || '',
        artiste: r.artiste || '',
        titre: r.titre || r.entree_originale || '',
        duree: r.duree || null,
        streamUrl: r.stream_url || null,
        erreur: r.erreur || null,
      }));
      preparationActive = preparationPistes.length > 0;
      rendrePreparation();
    } catch (err) {
      messageFormulaire(err.message || 'Impossible de préparer la pré-écoute.', 'erreur');
    } finally {
      el.btnPreparer.disabled = false;
      el.btnPreparer.textContent = texteOriginal;
    }
  }

  /* ------------------------------------------------------------------------
     Formulaire de lot, annulation, relance des échecs & suivi
     ------------------------------------------------------------------------ */
  let minuteurSuivi = null;
  let lotActifId = null;
  let lotActifEnCours = false;
  let echecsSuivi = 0;
  let derniereConfirmationLotId = null;
  let cleTerminesRendue = '';

  function lireItems() {
    return el.items.value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  function effacerValidation() {
    [el.items, el.categorie, el.destination].forEach((champ) => {
      if (champ) champ.removeAttribute('aria-invalid');
    });
    if (el.msgForm.dataset.origine) masquerMessageFormulaire();
  }

  function appliquerValeursParDefautAuFormulaire() {
    el.bitrate.value = reglages.bitrate;
  }

  function stopperSuivi() {
    if (minuteurSuivi !== null) {
      window.clearInterval(minuteurSuivi);
      minuteurSuivi = null;
    }
  }

  function afficherBilan(texte, type = 'info') {
    el.bilanLot.textContent = texte;
    el.bilanLot.className = `message ${type}`;
    el.bilanLot.hidden = false;
  }

  function masquerBilan() {
    el.bilanLot.hidden = true;
    el.bilanLot.textContent = '';
  }

  function rendreLot(lot) {
    el.zoneSuivi.hidden = false;
    lotActifId = lot.id;
    ecrireStockage(CLE_DERNIER_LOT, lot.id);

    const etat = lot.etat || 'en_cours';
    definirTexte(el.lotId, lot.id || '—');
    definirTexte(el.lotEtat, LIBELLES_ETAT_LOT[etat] || etat);

    const pistes = Array.isArray(lot.pistes) ? lot.pistes : [];
    const total = pistes.length;
    const termines = typeof lot.pistes_terminees === 'number'
      ? lot.pistes_terminees
      : pistes.filter((p) => p.statut === 'termine' || p.statut === 'erreur' || p.statut === 'annule').length;

    const nbOk = typeof lot.nb_ok === 'number'
      ? lot.nb_ok
      : pistes.filter((p) => p.statut === 'termine').length;
    const nbErreurs = typeof lot.nb_erreurs === 'number'
      ? lot.nb_erreurs
      : pistes.filter((p) => p.statut === 'erreur').length;

    definirTexte(
      el.lotCompteur,
      `${termines} / ${total} · ${nbOk} ok · ${nbErreurs} échec${nbErreurs > 1 ? 's' : ''}`
    );

    const dossier = lot.dossier_affiche || lot.dossier_cible || '—';
    definirTexte(el.lotDossier, dossier);

    const pct = typeof lot.progression_globale === 'number'
      ? Math.max(0, Math.min(100, lot.progression_globale))
      : 0;
    el.progGlobale.value = pct;
    definirTexte(el.progTexte, `${pct.toFixed(1).replace('.', ',')} %`);

    const estEnCours = etat === 'en_cours';
    lotActifEnCours = estEnCours;
    el.btnAnnulerLot.hidden = !estEnCours;
    el.btnAnnulerLot.disabled = !estEnCours;
    el.btnRelancerEchecs.hidden = estEnCours || nbErreurs === 0;
    el.btnRelancerEchecs.disabled = estEnCours || nbErreurs === 0;

    if (estEnCours) {
      masquerBilan();
    } else if (etat === 'annule') {
      afficherBilan(
        `Téléchargement annulé (${nbOk} son${nbOk > 1 ? 's' : ''} terminé${nbOk > 1 ? 's' : ''}, fichiers partiels nettoyés).`,
        'info'
      );
    } else if (etat === 'termine' && nbErreurs === 0 && total > 0) {
      const msg = `Tous les sons ont bien été téléchargés (${nbOk}/${total} sans erreur) !`;
      afficherBilan(msg, 'succes');
      if (derniereConfirmationLotId !== lot.id) {
        derniereConfirmationLotId = lot.id;
        messageFormulaire(msg, 'succes');
        notifier(msg, 'succes');
      }
    } else if (etat === 'termine' && nbErreurs > 0) {
      afficherBilan(
        `${nbOk} son${nbOk > 1 ? 's' : ''} téléchargé${nbOk > 1 ? 's' : ''} · ${nbErreurs} en erreur. Tu peux relancer uniquement les échecs.`,
        'erreur'
      );
    } else {
      masquerBilan();
    }

    const pistesVisibles = pistes.filter((p) => p.statut !== 'termine');

    const elementsPistes = pistesVisibles.map((p) => {
      const fragment = el.modelePiste.content.cloneNode(true);
      const li = fragment.querySelector('.piste');
      const statut = p.statut || 'en_attente';
      li.dataset.statut = statut;

      const titreEl = fragment.querySelector('.piste-titre');
      const artisteEl = fragment.querySelector('.piste-artiste');
      const badgeEl = fragment.querySelector('[data-role="statut"]');
      const progEl = fragment.querySelector('.piste-progression');
      const errEl = fragment.querySelector('.piste-erreur');

      definirTexte(titreEl, p.titre || p.entree || `Piste ${Number(p.id) + 1}`);
      definirTexte(artisteEl, p.artiste ? ` — ${p.artiste}` : '');
      definirTexte(badgeEl, LIBELLES_STATUT[statut] || statut);

      const progPiste = typeof p.progression === 'number' ? p.progression : 0;
      progEl.value = progPiste;

      if (p.erreur) {
        definirTexte(errEl, p.erreur);
        errEl.hidden = false;
      }

      return fragment;
    });

    el.listePistes.replaceChildren(...elementsPistes);

    const pistesTerminees = pistes.filter((p) => p.statut === 'termine');
    if (el.zoneTermines && el.listeTermines && el.modelePisteTerminee) {
      if (!pistesTerminees.length) {
        el.zoneTermines.hidden = true;
        el.zoneTermines.open = false;
        el.listeTermines.replaceChildren();
        cleTerminesRendue = '';
      } else {
        el.zoneTermines.hidden = false;
        definirTexte(
          el.resumeTermines,
          `Pistes terminées (${pistesTerminees.length})`
        );
        const nouvelleCle = `${lot.id}:${pistesTerminees.map((p) => `${p.id}:${p.fichier || ''}`).join(',')}`;
        if (nouvelleCle !== cleTerminesRendue) {
          cleTerminesRendue = nouvelleCle;
          const noeudsTermines = pistesTerminees.map((p) => {
            const fragment = el.modelePisteTerminee.content.cloneNode(true);
            definirTexte(
              fragment.querySelector('.piste-titre'),
              p.titre || p.entree || `Piste ${Number(p.id) + 1}`
            );
            definirTexte(
              fragment.querySelector('.piste-artiste'),
              p.artiste ? ` — ${p.artiste}` : ''
            );
            definirTexte(
              fragment.querySelector('.piste-fichier'),
              p.fichier || ''
            );
            const audio = fragment.querySelector('.piste-audio');
            if (audio) {
              audio.src = `/api/pistes/${encodeURIComponent(lot.id)}/${encodeURIComponent(p.id)}/audio`;
            }
            return fragment;
          });
          el.listeTermines.replaceChildren(...noeudsTermines);
        }
      }
    }

    if (estEnCours && minuteurSuivi === null) {
      minuteurSuivi = window.setInterval(() => rafraichirLot(lot.id), INTERVALLE_SUIVI_MS);
    } else if (!estEnCours) {
      stopperSuivi();
      rafraichirHistorique();
    }
  }

  async function rafraichirHistorique() {
    if (!el.selectHistorique) return;
    try {
      const lots = await requete('/api/traitements');
      if (!Array.isArray(lots) || lots.length <= 1) {
        el.selectHistorique.hidden = true;
        return;
      }
      const options = lots.map((l) => {
        const opt = document.createElement('option');
        opt.value = l.id;
        const total = Array.isArray(l.pistes) ? l.pistes.length : 0;
        const ok = typeof l.nb_ok === 'number' ? l.nb_ok : 0;
        opt.textContent = `${l.categorie || 'Lot'} (${ok}/${total}) · ${LIBELLES_ETAT_LOT[l.etat] || l.etat}`;
        opt.selected = l.id === lotActifId;
        return opt;
      });
      el.selectHistorique.replaceChildren(...options);
      el.selectHistorique.hidden = false;
    } catch (_) {}
  }

  async function rafraichirLot(id) {
    if (!id) return;
    try {
      const lot = await requete(`/api/traitements/${encodeURIComponent(id)}`);
      echecsSuivi = 0;
      rendreLot(lot);
    } catch (err) {
      echecsSuivi += 1;
      if (err.status === 404 || echecsSuivi >= ECHECS_CONSECUTIFS_MAX) {
        stopperSuivi();
        if (err.status === 404) ecrireStockage(CLE_DERNIER_LOT, null);
      }
    }
  }

  function demarrerSuivi(id) {
    stopperSuivi();
    echecsSuivi = 0;
    lotActifId = id;
    rafraichirLot(id);
    minuteurSuivi = window.setInterval(() => rafraichirLot(id), INTERVALLE_SUIVI_MS);
  }

  async function annulerLotEnCours() {
    if (!lotActifId) return;
    el.btnAnnulerLot.disabled = true;
    const texteOriginal = el.btnAnnulerLot.textContent;
    el.btnAnnulerLot.textContent = 'Annulation…';

    try {
      await requete(`/api/traitements/${encodeURIComponent(lotActifId)}/annuler`, {
        method: 'POST',
      });
      await rafraichirLot(lotActifId);
      notifier('Téléchargement annulé et fichiers partiels nettoyés.', 'info');
    } catch (err) {
      notifier(err.message || "Impossible d'annuler le téléchargement.", 'erreur');
      el.btnAnnulerLot.disabled = false;
    } finally {
      el.btnAnnulerLot.textContent = texteOriginal;
    }
  }

  async function relancerEchecsLot() {
    if (!lotActifId) return;
    el.btnRelancerEchecs.disabled = true;
    const texteOriginal = el.btnRelancerEchecs.textContent;
    el.btnRelancerEchecs.textContent = 'Relance…';

    try {
      derniereConfirmationLotId = null;
      await requete(`/api/traitements/${encodeURIComponent(lotActifId)}/relancer-echecs`, {
        method: 'POST',
      });
      demarrerSuivi(lotActifId);
    } catch (err) {
      notifier(err.message || 'Impossible de relancer les échecs.', 'erreur');
      el.btnRelancerEchecs.disabled = false;
    } finally {
      el.btnRelancerEchecs.textContent = texteOriginal;
    }
  }

  async function soumettreLot(evt) {
    evt.preventDefault();
    effacerValidation();
    masquerMessageFormulaire();

    if (preparationActive) {
      synchroniserTextareaDepuisPreparation();
    }

    const lignes = lireItems();
    if (!lignes.length) {
      el.items.setAttribute('aria-invalid', 'true');
      messageFormulaire('Saisis au moins une piste (URL ou recherche).', 'erreur', 'items');
      el.items.focus();
      return;
    }
    if (lignes.length > MAX_PISTES_PAR_LOT) {
      el.items.setAttribute('aria-invalid', 'true');
      messageFormulaire(`Maximum ${MAX_PISTES_PAR_LOT} pistes par lot.`, 'erreur', 'items');
      el.items.focus();
      return;
    }

    fermerPreparation();

    const categorie = nettoyerCategorie(el.categorie.value) || 'Général';
    if (!el.destination.value.trim()) synchroniserDepuisCategorie();
    resoudreMotCleDestination();
    const dossierPerso = nettoyerChemin(el.destination.value) || null;

    el.btnLancer.disabled = true;
    const texteBtn = el.btnLancer.textContent;
    el.btnLancer.textContent = 'Démarrage…';

    try {
      const payload = {
        items: lignes,
        categorie,
        dossier_perso: dossierPerso,
        bitrate: el.bitrate.value,
      };
      const res = await requete('/api/traitements', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res && res.lot_id) {
        derniereConfirmationLotId = null;
        demarrerSuivi(res.lot_id);
        rafraichirHistorique();
        el.zoneSuivi.scrollIntoView({ behavior: prefereMoinsDeMouvement() ? 'auto' : 'smooth', block: 'start' });
      }
    } catch (err) {
      messageFormulaire(err.message || 'Impossible de démarrer le lot.', 'erreur');
    } finally {
      el.btnLancer.disabled = false;
      el.btnLancer.textContent = texteBtn;
    }
  }

  async function ouvrirDossier(corps) {
    try {
      const res = await requete('/api/ouvrir-dossier', {
        method: 'POST',
        body: JSON.stringify(corps || {}),
      });
      if (res && res.ouvert) {
        notifier(`Dossier ouvert : ${res.ouvert}`, 'info');
      }
    } catch (err) {
      notifier(err.message || "Impossible d'ouvrir le dossier.", 'erreur');
    }
  }

  function brancherArretAppli() {
    if (!el.btnArreter) return;
    el.btnArreter.addEventListener('click', async () => {
      if (lotActifEnCours) {
        const ok = window.confirm(
          "Un lot est encore en cours de téléchargement. Arrêter quand même l'application ?"
        );
        if (!ok) return;
      }
      el.btnArreter.disabled = true;
      stopperSuivi();
      definirTexte(el.etatArret, 'Arrêt en cours…');
      try {
        await requete('/api/arreter', { method: 'POST' });
        definirTexte(el.etatArret, 'Serveur arrêté — tu peux fermer cet onglet.');
        notifier('Serveur arrêté proprement.', 'info');
      } catch (_) {
        definirTexte(el.etatArret, 'Serveur arrêté — tu peux fermer cet onglet.');
      }
    });
  }

  function init() {
    reglages = chargerReglages();
    appliquerStyles();
    initialiserNotification();
    initialiserPanneau();
    synchroniserControlesPanneau();
    rendreCategories();
    rendreRaccourcis();
    appliquerValeursParDefautAuFormulaire();
    restaurerBrouillon();
    brancherDestination();
    brancherPanneau();
    brancherArretAppli();

    [el.items, el.categorie, el.destination].forEach((champ) => {
      if (champ) champ.addEventListener('input', sauvegarderBrouillon);
    });

    el.items.addEventListener('input', effacerValidation);

    if (el.btnParcourirDest) {
      el.btnParcourirDest.addEventListener('click', () =>
        choisirDossierPourChamp(el.destination, el.btnParcourirDest, (m) => statutDestination(m, Boolean(m)))
      );
    }
    if (el.btnParcourirRacc) {
      el.btnParcourirRacc.addEventListener('click', () =>
        choisirDossierPourChamp(el.persoRaccChemin, el.btnParcourirRacc, (m) => messageRaccourci(m, Boolean(m)))
      );
    }

    el.btnPreparer.addEventListener('click', preparerApercu);
    if (el.btnMasquerPreparation) {
      el.btnMasquerPreparation.addEventListener('click', masquerPreparation);
    }
    el.btnViderPreparation.addEventListener('click', fermerPreparation);

    el.listePreparation.addEventListener(
      'play',
      (evt) => {
        if (evt.target && evt.target.tagName === 'AUDIO') stopperAutresAudios(evt.target);
      },
      true
    );
    if (el.listeTermines) {
      el.listeTermines.addEventListener(
        'play',
        (evt) => {
          if (evt.target && evt.target.tagName === 'AUDIO') stopperAutresAudios(evt.target);
        },
        true
      );
    }

    el.form.addEventListener('submit', soumettreLot);

    el.btnAnnulerLot.addEventListener('click', annulerLotEnCours);
    el.btnRelancerEchecs.addEventListener('click', relancerEchecsLot);

    document.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape') {
        if (el.dialog && el.dialog.open) {
          fermerPanneau();
        } else if (!el.zonePreparation.hidden) {
          masquerPreparation();
        } else if (dyn.notifBoite && !dyn.notifBoite.hidden) {
          masquerNotification();
        }
        return;
      }
      if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
        if (el.dialog && el.dialog.open) return;
        evt.preventDefault();
        if (evt.shiftKey) preparerApercu();
        else el.form.requestSubmit();
      }
    });

    if (el.selectHistorique) {
      el.selectHistorique.addEventListener('change', () => {
        const id = el.selectHistorique.value;
        if (id) demarrerSuivi(id);
      });
    }

    verifierSante();
    rafraichirHistorique();

    const dernierLot = lireStockage(CLE_DERNIER_LOT);
    if (dernierLot) {
      rafraichirLot(dernierLot);
    }
  }

  init();
})();