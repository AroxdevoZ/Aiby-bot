# Système de Pets

Mini-jeu de collection inspiré de Pokémon : les membres achètent des œufs avec la monnaie du module Coins, les font éclore en discutant, font évoluer leurs créatures et les font combattre (duels, Dresseurs, Boss).

## Mise en route

1. `node deploy-commands.js` pour enregistrer `/pet` et `/admin`.
2. Dashboard → **Pets → Réglages** : activer le système (le module **Coins** doit aussi être activé pour acheter des œufs).
3. **Pets → Espèces** : créer des espèces (4 formes : œuf, base, évolution 1, évolution 2), leurs images et leurs stats.
4. **Pets → Œufs** : créer les catégories (prix, messages pour éclore) et choisir leur contenu avec des poids (les % sont calculés).
5. Les membres achètent avec `/pet boutique` ou le bouton « Œufs de Pets » de `/boutique`.

### Anti-spam complet (facultatif)

Pour la longueur minimum et la détection des messages répétés, le bot doit lire le texte des messages : sur le portail développeur Discord → Bot, coche **Message Content Intent**, puis redémarre. Aiby (et les bots personnalisés) l’utilisent automatiquement s’il est coché, et démarrent sans s’il ne l’est pas. Sans lui, seuls le délai entre messages et les salons exclus s’appliquent. (`MESSAGE_CONTENT_INTENT=false` dans le `.env` le désactive.)

## Commandes

| Membres | |
|---|---|
| `/pet boutique` | Boutique d’œufs |
| `/pet incubateur` | Progression des œufs, mise en incubation des œufs en réserve |
| `/pet sac` | Potions de combat possédées |
| `/pet collection [membre]` | Collection, avec fiche de chaque Pet |
| `/pet voir [pet] [membre]` | Fiche détaillée (image, niveau, EXP, ATK/DEF/PV, évolution) |
| `/pet equipe [pet] [place]` | Pet actif (place 1) et équipe |
| `/pet evoluer pet` | Évolution (au choix du membre, quand le niveau est atteint) |
| `/pet renommer pet nom` | Surnom |
| `/pet relacher pet` | Relâcher un Pet (supprimé définitivement, avec confirmation) ; aussi via le bouton « Relâcher » de sa fiche |
| `/pet stats [membre]` · `/pet classement` | Statistiques et classements (niveaux, collection, duels, Boss) |
| `/pet duel @membre` | Duel avec le Pet actif (invitation à accepter) |
| `/pet dresseurs` · `/pet boss` | Événements en cours |

| Staff (`Gérer le serveur`) | |
|---|---|
| `/admin pet creer / modifier / supprimer / donner / retirer` | Espèces et Pets des membres |
| `/admin oeuf creer / modifier / donner` | Catégories d’œufs |
| `/admin pets config` | Réglages principaux |
| `/admin dresseur creer / lancer / terminer` | Dresseurs |
| `/admin boss creer / invoquer / terminer / supprimer` | Boss communautaires |

Tout ce qui est faisable en commande l’est aussi dans le dashboard, en plus complet.

## Règles du jeu

- **Stats d’un Pet** = stats de sa forme + croissance par niveau × (niveau − 1) + bonus individuel tiré à l’éclosion.
- **EXP** pour passer du niveau N au suivant = base + palier × (N − 1).
- **Dégâts** = ATK × 1,5 − DEF adverse × 0,5, ± variation, × critique, × avantage de type ; minimum 1. Au-delà du nombre de tours max : match nul.
- **Duels au tour par tour** (par défaut) : à son tour, chaque joueur choisit **Attaquer**, **Objet** ou **Abandonner**. Sans action dans le temps imparti (60 s), le Pet attaque tout seul ; 3 tours manqués d’affilée = abandon. Celui qui abandonne ne gagne rien, et un abandon avant le 2e tour ne rapporte rien à personne. Le mode « automatique » reste disponible dans les réglages.
- **Potions** : articles de la boutique du serveur (`/boutique` et panneau public) de type « Potion de Pet ». Les 3 potions de base (soin 35 % des PV max, attaque +30 % pendant 3 tours, défense +30 % pendant 3 tours) sont ajoutées toutes seules la première fois que les Pets sont activés ; prix, effet et durée se modifient dans Dashboard → Boutique, et on peut en créer d’autres. À l’achat, la potion va dans le sac du membre (`/pet sac`).
  - **Duel et Dresseur au tour par tour** : bouton 🎒 « Objet » (boire une potion prend le tour).
  - **Boss et Dresseur automatique** : avant le combat, le membre choisit les potions emportées (une de chaque). Attaque et défense sont bues au début, le soin automatiquement sous 40 % de PV ; seules les potions bues sont retirées du sac.
  - Duels en mode « automatique » : pas de potions (le mode tour par tour est celui par défaut).
  - Un achat de potion remboursé retire la potion du sac si elle n’a pas été bue.
- **Salon des duels** : dans les réglages (ou `/admin pets config salon_duels`), choisis le ou les salons où `/pet duel` est autorisé ; aucun = partout.
- **Limites des duels** : délai entre duels, nombre de duels récompensés par paire d’adversaires et par jour (au-delà : combat amical, sans récompense).
- **Dresseurs** : l’équipe du membre affronte celle du Dresseur, dans l’ordre. Tentatives limitées ; un membre qui a gagné ne peut plus l’affronter.
- **Boss** : un seul à la fois ; les dégâts s’additionnent dans une barre de vie commune. Vaincu : tous les participants reçoivent la récompense de participation, les meilleurs un bonus selon leur place. Temps écoulé : échec. Le bot publie le classement final.

## Code

- `modules/pets/config.js` réglages · `db.js` tables · `catalog.js` espèces, formes, œufs · `pets.js` Pets des membres
- `incubator.js` achat, incubation, anti-abus, éclosion · `battle.js` moteur de combat · `arena.js` duels, Dresseurs, Boss
- `duel.js` duels au tour par tour · `ui.js` embeds/boutons · `interactions.js` `/pet`, boutons, minuteur · `admin.js` `/admin`
- `dashboard/pets.js` + vues `dashboard/views/pets*.ejs`

Potions : `modules/pets/items.js` (sac, effets, création des potions de base).

Tables : `pet_inventory`, `pet_items_seeded`, `pet_species`, `pet_forms`, `pet_eggs`, `pet_egg_pool`, `user_pets`, `user_eggs`, `pet_incubation_state`, `pet_battles`, `pet_trainers`, `pet_bosses`, `boss_events`, `boss_contributions`, `pet_rewards`. Images dans `data/pets/<serveur>/`.
