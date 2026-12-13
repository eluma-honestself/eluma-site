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

- **Réservations** : les demandes à traiter (Confirmer / Proposer / Refuser ouvrent les mêmes pages que dans l'email), les séances à venir avec leur statut de paiement (À payer / Payé), et pour chaque séance confirmée : Déplacer (le client reçoit un email avec la nouvelle date), Marquer payé (espèces, virement…), Renvoyer le lien de paiement, Annuler (le jour redevient réservable ; le client n'est pas prévenu automatiquement).
- **Nouvelle séance** : tu choisis la date pour quelqu'un (nom, email, type, nombre de personnes, date, heure, code promo). La séance est confirmée, le jour est bloqué, et la personne reçoit un email avec la date, l'heure, le montant et le lien de paiement.
- **Jours bloqués** : bloquer un jour ou une période (vacances), débloquer.
- **Avis** : publier, refuser, retirer un avis publié.
- **Codes promo** : ajouter, modifier ou supprimer un code. Le site et les demandes utilisent la liste tout de suite.

## Paiement en ligne (Stripe, en AUD)
Prix : 100 $ en individuel, 50 $ par personne en groupe (1 → 50 $, 2 → 100 $, 3 → 150 $… jusqu'à 6), moins le code promo éventuel.

Fonctionnement : quand une séance est confirmée (par toi, ou quand le client choisit une date proposée, ou depuis « Nouvelle séance »), le mail de confirmation contient le montant et un bouton « Pay online ». Le client paie sur la page sécurisée de Stripe. Le site marque alors la séance « Payée » et envoie un reçu au client et un avis à Eliot. Les données de carte ne passent jamais par ce site.

Réglages à faire une seule fois :
1. Créer un compte sur stripe.com et activer le compte (AUD).
2. Dans Stripe → Développeurs → Clés API : copier la clé secrète (`sk_live_…`).
3. Dans Stripe → Développeurs → Webhooks : ajouter l'adresse `https://elumabreathwork.sarl/api/stripe-webhook`, événements `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` et `charge.refunded`, puis copier le « secret de signature » (`whsec_…`).
4. Dans Netlify (*Environment variables*) : `STRIPE_SECRET_KEY` = la clé secrète, `STRIPE_WEBHOOK_SECRET` = le secret du webhook. Relancer un déploiement.

Pour tester sans argent réel, utiliser d'abord les clés de test (`sk_test_…`) et la carte 4242 4242 4242 4242. Les remboursements se font depuis le tableau de bord Stripe.
