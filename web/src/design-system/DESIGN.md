Formule est le système de design d'un SaaS pour les professionnels de la cosmétique : formules, lots, matières premières, conformité. L'interface est calme et précise. Elle laisse la place aux chiffres et aux statuts. Sa palette est terreuse et discrète : sable, ocre, brun.

## Principes

- **Calme d'abord.** Fonds neutres chauds, teintés de sable (`ground`, `surface`, `sunken`), texte `ink` brun-noir. La couleur n'apparaît que là où elle dit quelque chose.
- **Un seul accent.** L'ocre `accent` marque l'action clé de l'écran, une fois. Le brun `deep` marque la carte mise en avant, une fois. Tout le reste est neutre.
- **Plat et concentrique.** Pas d'ombre sur les cartes, pas de contour décoratif. La profondeur vient de trois niveaux de fond et de rayons qui s'emboîtent.
- **Le chiffre est le héros.** Les valeurs sont grandes (`metric`), toujours accompagnées d'une période et d'une variation.
- **Rien ne repose sur la couleur seule.** Un statut, c'est un point ou une flèche et un mot.

## Ton et contenu

- Écrivez en français, au vouvoiement, en phrases courtes. Pas de point d'exclamation, pas d'emoji.
- Casse de phrase partout : titres, boutons, onglets, colonnes. « Lots à libérer », jamais « Lots À Libérer » ni « LOTS À LIBÉRER ».
- Pas de surtitre au-dessus des titres. Un titre se suffit ; le contexte vient de la navigation.
- Un bouton commence par un verbe à l'infinitif et nomme son objet : « Créer une formule », « Libérer le lot », « Exporter ». Jamais « OK », « Valider » seul ou « Cliquez ici ».
- Utilisez le vocabulaire du métier tel quel : lot, formule, matière première, DIP, INCI, numéro CAS. Les statuts d'un lot sont « Libéré », « En contrôle », « Bloqué ».
- Formatez à la française : « 1 284 », « 12,5 % », « 4 800 unités », « 11 déc. 2026 ». L'unité va dans le libellé du champ : « Concentration (%) ».
- Une erreur dit ce qui ne va pas et quoi faire : « La limite pour cet usage est de 10 %. » Jamais « Valeur invalide ».
- Un état vide dit ce qui apparaîtra ici et propose l'action qui le remplit.

## Couleur

Deux thèmes, `light` et `dark`, portés par les mêmes tokens. N'écrivez jamais une valeur en dur.

| Niveau | Token | Rôle |
| --- | --- | --- |
| Page | `ground` | Le fond, derrière tout. |
| Contenu | `surface` | Cartes, panneaux, champs, menus. |
| Creux | `sunken` | Tuiles dans une carte, en-tête de tableau, ligne survolée. |
| Contrôle | `fill`, `fill-hover` | Bouton secondaire, bouton icône, badge neutre. |

- Texte principal en `ink`, secondaire en `ink-muted`. Les deux tiennent 4,5:1 sur `ground`, `surface`, `sunken` et `fill`, dans les deux thèmes.
- `ink` est aussi l'aplat fort : bouton `primary`, onglet actif, case cochée. Le texte posé dessus est `on-ink`.
- `accent` est toujours un aplat avec du texte `on-accent`. Ne l'utilisez jamais comme couleur de texte, de trait fin ou d'icône sur fond clair : il n'y est pas lisible. Pour un lien, une barre de progression ou un repère, prenez `accent-strong`.
- `deep` est un fond. Posez-y `on-deep` et `on-deep-muted`, jamais `ink-muted` : pas de gris sur une couleur.
- Statuts : `positive`, `warning`, `negative` pour le texte et les points ; `positive-soft`, `warning-soft`, `negative-soft` pour les fonds teintés. Chaque statut porte un mot. Le vert, l'ambre et le brique ne servent qu'à cela.
- `accent-soft` teinte un fond d'information neutre (bandeau, avatar). `scrim` est le voile derrière une fenêtre modale, rien d'autre.
- Filets : `line` pour séparer (décoratif), `line-strong` pour le contour d'un contrôle (3:1).

## Typographie

- Une famille, **Onest** (`sans`), en trois graisses : 400 pour le texte, 500 pour les libellés, 600 pour les titres et les chiffres. **Geist Mono** (`mono`) pour les références.
- Un seul `display` par écran, pour le titre d'accueil. Les pages intérieures commencent en `title`.
- Titres de carte en `heading`, titres de tuile en `subheading`, texte en `body`, libellés et boutons en `label`, métadonnées en `caption`.
- Rien en dessous de 13 px. Si un texte ne tient pas, raccourcissez-le.
- Chiffres clés en `metric`. Dans un tableau, alignez les nombres à droite ; ce qui se compare caractère par caractère passe en `code`.
- Numéros de lot, références de formule, numéros CAS et codes INCI en `code` : « LOT-2611-042 ».
- Les titres se resserrent (`letter-spacing` négatif des styles) ; le texte courant reste à 0. Lignes de 45 à 75 caractères pour un paragraphe.

## Espacement et mise en page

- Base 4 px ; n'utilisez que les tokens `space-*`.
- Le rythme : `space-2` dans un contrôle, `space-3` entre contrôles voisins, `space-4` entre tuiles, `space-6` dans et entre les cartes, `space-10` entre sections.
- Resserrez ce qui va ensemble, écartez ce qui se distingue : un libellé est à `space-2` de son champ et à `space-6` du champ précédent.
- Grille de 12 colonnes, gouttière `space-6`, marges de page `space-6` sur ordinateur et `space-4` sur mobile. Les cartes occupent 3, 4, 6, 8 ou 12 colonnes ; variez les largeurs plutôt que d'aligner des cartes identiques.
- Une carte `surface` ne contient jamais une autre carte `surface`. À l'intérieur, regroupez avec une tuile `sunken`. Deux niveaux au plus.
- Contrôles à `control-md` (40 px) par défaut, `control-lg` pour l'action principale, `control-sm` dans les barres denses.

## Responsive

- Posez `AppShell` à la racine : c'est le conteneur `fm-app` que les composants interrogent. Ils s'adaptent à sa largeur par requête de conteneur, pas à celle de la fenêtre.
- Trois paliers. Au-dessus de `bp-medium` (1 080 px) : barre latérale complète. Entre `bp-compact` et `bp-medium` : barre réduite à ses icônes. Sous `bp-compact` (720 px) : une colonne, navigation en barre basse.
- Sous `bp-compact`, sans rien écrire : les contrôles `md` passent à 48 px de haut, les cartes resserrent leur marge à `space-5`, `Modal` devient une feuille ancrée en bas, `Stepper` passe à la verticale, `PageHeader` réduit son titre et étire ses actions, `DataList` empile libellé et valeur, `Pagination` se résume à « 5 sur 12 ».
- `Table` suit sa propre largeur (`bp-table`, 600 px) : en dessous, ses lignes deviennent des fiches, ou il défile avec `responsive="scroll"`.
- Rangez tuiles, cartes et champs dans une `Grid` : le nombre de colonnes suit la place disponible, sans point de rupture à écrire.
- `Tabs` ne passe jamais à la ligne : il défile à l'horizontale.
- Le titre d'accueil `display` descend à 32 px sur mobile, `title` à 24 px. Le texte courant ne change pas de taille.
- Pour une adaptation qui manque, écrivez `@container fm-app (max-width: 720px)` et recopiez la valeur du token : une variable CSS ne fonctionne pas dans une requête.
- Cible tactile minimale de 44 px sur mobile, 8 px au moins entre deux cibles.

## Rayons

- Tout ce qui se clique et tient sur une ligne est une pastille : `radius-full` pour les boutons, onglets, badges et avatars.
- Cartes en `radius-xl`, tuiles en `radius-lg`, champs en `radius-md`, case à cocher en `radius-xs`.
- Les rayons sont concentriques : un élément à `space-2` du bord d'une carte `radius-xl` prend `radius-lg`.

## Élévation

- Les cartes sont plates : ni ombre, ni contour. Elles se détachent par `surface` sur `ground`.
- `shadow-lg` uniquement pour ce qui flotte au-dessus de la page : menu, popover, fenêtre modale, notification.
- `shadow-sm` pour une carte cliquable au survol ou un en-tête collant.

## États et focus

- Survol : le fond passe au token `-hover` (`fill-hover`, `accent-hover`, `ink-soft`). Pression : l'échelle descend à 0,98.
- Focus clavier : `focus-ring` sur tout contrôle, sans exception. Deux pixels de `surface`, puis deux pixels pleins.
- Désactivé : opacité 0,45, curseur interdit, et une raison écrite à côté.
- Sélection (ligne de tableau) : fond `sunken` et case cochée.

## Mouvement

- 120 ms pour un retour immédiat (survol, pression), 200 ms pour un changement d'état (onglet, progression), 320 ms au plus pour l'entrée d'un panneau.
- Une seule courbe, `cubic-bezier(0.25, 1, 0.5, 1)` : départ vif, arrivée douce. Pas de rebond, pas d'élastique.
- Animez `opacity`, `transform` et les couleurs, jamais la hauteur ou la largeur d'un bloc de contenu.
- Respectez `prefers-reduced-motion` : les composants coupent leurs transitions.

## Iconographie

- Icônes au trait **Lucide** (licence ISC), fournies par le composant `Icon` : trait de 1,75, coins arrondis, couleur héritée du texte.
- 20 px par défaut, 16 px dans un badge ou un contrôle compact, 24 px isolée.
- Une icône accompagne un mot. Seule, elle passe par `IconButton` avec un `label`.
- Pas d'icône dans un carré coloré au-dessus d'un titre, pas d'emoji, pas de mélange avec des icônes pleines.
- Le système n'a pas encore de logo : écrivez le nom en Onest 600, en `ink`.

## Graphiques

- Série principale en `ink`, série mise en avant en `accent`, reste à faire en hachures (`fill-hover` sur `sunken`). Deux séries pleines au plus par graphique.
- Sur fond clair, `accent` ne porte jamais seul une valeur : étiquetez la barre ou doublez-la d'une légende.
- Barres arrondies en `radius-xs`, axes et graduations en `ink-muted` `caption`, grille en `line`. Le composant `BarChart` applique ces règles.
- Chaque graphique a un titre qui dit ce qu'on y lit, et une période.

## Composants

Les composants vivent dans `components/bundle.js` sous `window.Formule` et attendent React 18. Leurs styles sont dans `components/bundle.css`. Le thème se choisit avec `data-theme="light"` ou `data-theme="dark"` sur `<html>`.

| Famille | Composants |
| --- | --- |
| Actions | `Button`, `IconButton`, `Link`, `Menu` |
| Mise en page | `AppShell`, `Grid` |
| Navigation | `Tabs`, `Sidebar`, `Breadcrumb`, `Pagination`, `Stepper`, `PageHeader` |
| Saisie | `Input`, `Textarea`, `Select`, `Checkbox`, `RadioGroup`, `Switch`, `FileUpload`, `Tag` |
| Statut et retours | `Badge`, `Progress`, `Alert`, `Toast`, `Tooltip`, `Spinner`, `Skeleton`, `EmptyState` |
| Conteneurs | `Card`, `Stat`, `Modal`, `Accordion` |
| Données | `Table`, `DataList`, `Timeline`, `BarChart` |
| Identité | `Avatar`, `Icon` |

- Un seul aplat `ink` par groupe : l'onglet actif, l'entrée active de la barre latérale, la page courante, l'étape terminée.
- `Alert` reste dans la page, `Toast` passe et disparaît, `Modal` interrompt. Choisissez le moins intrusif qui suffit.
- `Badge` donne un état, `Tag` décrit un attribut. Seul le `Badge` porte une couleur de statut.
- `Table` porte sa barre d'outils, sa sélection groupée et son pied : ne les reconstruisez pas autour.

## À ne pas faire

- Plus d'un bouton `accent` ou plus d'une carte `deep` par écran.
- Des dégradés, du flou d'arrière-plan, des ombres portées sur les cartes.
- Une carte dans une carte, un contour coloré sur un seul côté d'une carte.
- Du texte gris sur un fond coloré, du texte `accent` sur fond clair.
- Des pastilles de statut pleines sur chaque ligne d'un tableau.
- Une fenêtre modale pour une simple confirmation de réussite : c'est le rôle du `Toast`.
- Des chiffres sans période ni comparaison.
