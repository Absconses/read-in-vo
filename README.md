# Read in VO

Bibliothèque multilingue assistée (EN · ES · DE) pour lire de vraies nouvelles en version originale, 100 % hors ligne et sans compte.

- **Application en ligne (GitHub Pages)** : https://absconses.github.io/read-in-vo/
- **Dépôt GitHub** : https://github.com/Absconses/read-in-vo

---

## Travailler sur le projet de partout

### 1. Depuis Antigravity (PC ou téléphone)
Le dépôt `Absconses/read-in-vo` est connecté au projet : tu peux ouvrir ta conversation ou en créer une nouvelle depuis n'importe quel navigateur ou téléphone, demander des modifications et pousser directement sur `main`.

### 2. Depuis n'importe quel navigateur sans rien installer (`github.dev`)
Ouvre simplement :
- https://github.dev/Absconses/read-in-vo

Cela lance VS Code directement dans le navigateur (PC ou tablette) pour modifier un fichier et commiter sur `main`.

### 3. Depuis un autre PC en local
```bash
git clone https://github.com/Absconses/read-in-vo.git
cd read-in-vo
python3 -m http.server 8000
```
Puis ouvre `http://localhost:8000` dans le navigateur.

Avant de commencer à coder sur un autre PC, récupère toujours les dernières modifications :
```bash
git pull
```
Et quand tu as fini :
```bash
git add -A
git commit -m "Description de la modification"
git push
```

### 4. Déploiement automatique
Chaque `git push` sur la branche `main` met automatiquement à jour **https://absconses.github.io/read-in-vo/** en 1 à 2 minutes.

> **Rappel PWA :** après une modification de `index.html`, `styles.css`, `app.js` ou des livres, pense à incrémenter `CACHE_NAME` dans `sw.js` (ex. `read-in-vo-v8` → `read-in-vo-v9`) pour que les téléphones ayant installé l'application se mettent à jour immédiatement.

---

## Synchroniser sa progression et son carnet (Téléphone ↔ PC)

Dans l'application (bouton **⇄ Transférer** en haut de la bibliothèque) :
- **Lien de transfert instantané** : génère un lien `#sync=...` contenant la progression, le carnet de mots et les réglages (sans compte et sans serveur). Il suffit d'ouvrir le lien sur l'autre appareil pour fusionner les données.
- **Sauvegarde `.json`** : export et import d'un fichier de sauvegarde local.

Dans le **Carnet de mots VO** :
- Bouton **⤢ En grand** pour ouvrir le carnet en grand écran.
- Bouton **✕** sur chaque mot pour retirer ceux que l'élève connaît déjà.
- **Export** en `.txt`, `.csv` (Excel / LibreOffice / Anki), **Copier** ou **Imprimer**.
