# eluma : avis validés par email

## Contenu du dossier
Tous les fichiers sont au même niveau, sans dossier :
- `index.html` : le site
- `review-submit.mjs`, `review-moderate.mjs`, `reviews.mjs` : les 3 scripts (réception d'un avis, page de validation, liste des avis publiés)
- `netlify.toml` et `package.json` : réglages pour Netlify

## Réglages à faire une seule fois dans Netlify
Dans *Site configuration → Environment variables*, ajouter :

| Nom | Valeur |
|---|---|
| `RESEND_API_KEY` | la clé créée sur resend.com (commence par `re_`) |
| `REVIEW_SECRET` | une longue phrase secrète, au moins 16 caractères, que personne ne connaît |
| `NOTIFY_EMAIL` | facultatif, `eluma.honestself@gmail.com` par défaut |

Le compte Resend doit être créé avec l'adresse eluma.honestself@gmail.com : sans nom de domaine vérifié, Resend n'envoie qu'à l'adresse du compte.

## Fonctionnement
1. Un client laisse un avis (la note est obligatoire).
2. Un email arrive avec l'avis et une traduction anglaise proposée.
3. « Publier » ouvre une page où tu peux corriger la traduction puis confirmer. L'avis apparaît alors sur le site, à la suite des autres.
4. « Refuser » ouvre une page de confirmation. L'avis n'est jamais affiché.

Les 5 premiers avis restent écrits dans `index.html`.

## Back office (`/admin`)
Une page protégée par mot de passe pour gérer le site : réservations, jours bloqués, avis, codes promo.

Réglage à faire une seule fois dans Netlify (*Site configuration → Environment variables*) :

| Nom | Valeur |
|---|---|
| `ADMIN_PASSWORD` | le mot de passe de ton choix (long, unique) |

Sans cette variable, la page reste fermée. Après 5 mots de passe faux, la connexion est bloquée 15 minutes. La session dure 12 heures.

- **Réservations** : les demandes à traiter (Confirmer / Proposer / Refuser ouvrent les mêmes pages que dans l'email), les séances à venir, et un bouton pour annuler une séance confirmée (le jour redevient réservable ; le client n'est pas prévenu automatiquement).
- **Jours bloqués** : bloquer un jour ou une période (vacances), débloquer.
- **Avis** : publier, refuser, retirer un avis publié.
- **Codes promo** : ajouter, modifier ou supprimer un code. Le site et les demandes utilisent la liste tout de suite.
