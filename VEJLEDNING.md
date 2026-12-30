# Beerpong-turnering – sådan går du live

Siden består af tre visninger:

- **Mit hold** (`#hold`): det link du sender ud. Hold tilmelder sig med et holdnavn, får en holdkode og kan se deres kamp, bord og plads i køen. Når en kamp er slut, trykker begge hold hvem der vandt. Er de enige, er kampen afgjort, bordet bliver frit og næste kamp i køen får bordet.
- **Storskærm** (`#skaerm`): til et tv. Kører som diasshow (et nyt dias hvert 10. sekund) med borde, næste kampe, seneste resultater og turneringsplanen, delt op så det passer til skærmen. Når en kamp er afgjort, vises resultatet stort i nogle sekunder. Knapperne nederst kan sætte på pause, skifte dias og vise fuld skærm; piletasterne og mellemrum virker også.
- **Arrangør** (`#admin`): beskyttet med en kode, du selv vælger første gang. Her vælger du antal borde, lukker tilmeldingen, starter turneringen, omdøber og fjerner hold, laver nye holdkoder, afgør uenigheder og retter resultater.

Turneringen er ren knockout, og alle hold spiller i hver runde. Er der et ulige antal hold, sidder ét tilfældigt hold over (helst et, der ikke har siddet over før). Når der er 9 til 15 hold tilbage, spilles en playoff-runde med præcis så mange kampe, at der bliver 8 hold til kvartfinalen. Starter turneringen med færre end 9 hold, bliver det i stedet 4 hold til semifinalen. Fra kvartfinalen og frem sidder ingen over. Fx 20 hold: 10 kampe, så playoff med 2 kampe (6 hold venter), og så kvartfinale, semifinale og finale.

Arrangøren kan slå til, at næste runde må starte, før den forrige er færdig. Så sættes to vindere sammen i en ny kamp, så snart de begge har vundet. Kampen får dog først et bord, når alle kampe i runden før har fået et bord.

Hver person kan selv vælge sprog øverst på siden: dansk, engelsk, tysk, fransk, spansk eller japansk.

Uden opsætning kører siden i **demo-tilstand**, hvor alt kun gemmes i den browser, du bruger. Følg de to trin herunder for at gå live.

## 1. Firebase (gratis database, ca. 5 minutter)

1. Gå til https://console.firebase.google.com og log ind med en Google-konto.
2. Klik **Opret et projekt** (Create a project), giv det et navn, fx `beerpong`. Google Analytics kan slås fra.
3. I menuen til venstre: **Databases & Storage → Firestore** (eller skriv `Firestore` i **Search for products** øverst). Klik **Create database**. Vælg standardudgaven (Standard edition), hvis du bliver spurgt, en placering i Europa (fx `eur3`) og **Start in production mode**.
4. Åbn fanen **Rules**, erstat alt med indholdet af filen `firestore.rules` herunder, og klik **Publish**:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /turneringer/{id} {
      allow read, write: if true;
    }
  }
}
```

5. Klik **Settings** i menuen til venstre (lige under Project Overview) og vælg **General** / **Project settings**. Rul ned til **Your apps**, klik på web-ikonet `</>`, giv appen et navn og klik **Register app** (Firebase Hosting skal ikke slås til).
6. Du får vist en `firebaseConfig = { ... }`. **Din konfiguration (projekt `beerpong-3d68b`) er allerede sat ind i `config.js` i zip-filen**, så dette trin kan springes over. Til en anden turnering kopierer du blokken ind i `config.js`, så filen ser sådan ud:

```js
export const firebaseConfig = {
  apiKey: "...",
  authDomain: "...",
  projectId: "...",
  storageBucket: "...",
  messagingSenderId: "...",
  appId: "..."
};
export const tournamentId = 'main';
```

   Nøglerne i firebaseConfig er ikke hemmelige. Det er reglerne i trin 4, der bestemmer adgangen.

## 2. GitHub Pages

1. Gå til https://github.com/new. Kald repoet fx `beerpong-turnering`, vælg **Public** (GitHub Pages er gratis for offentlige repoer) og klik **Create repository**.
2. Klik **uploading an existing file** og træk disse filer ind: `index.html`, `app.js`, `engine.js`, `store.js`, `config.js` (med din Firebase-konfiguration fra trin 1.6) og gerne `VEJLEDNING.md`. Klik **Commit changes**.
3. Gå til **Settings → Pages**. Under **Build and deployment** vælger du **Deploy from a branch**, branch `main` og mappen `/ (root)`, og klikker **Save**.
4. Efter et minut eller to ligger siden på `https://<dit-brugernavn>.github.io/beerpong-turnering/`. Tilmeldingslinket er samme adresse med `#hold` til sidst, og storskærmen `#skaerm`.

Vil du prøve siden før Firebase er sat op, kan du uploade `config.js` uændret. Så kører den i demo-tilstand.

## På dagen

1. Åbn **Arrangør**, opret turneringen og vælg din arrangør-kode.
2. Del tilmeldingslinket (fx som QR-kode på storskærmen eller i en chat).
3. Vælg antal borde. Det kan ændres undervejs: fjerner du et bord, spilles kampen på det færdig først.
4. Klik **Start turneringen**, når alle er tilmeldt. Tilmeldingen lukker, og holdene trækkes tilfældigt.
5. Sæt **Storskærm** på et tv.

## Godt at vide

- Et hold, der skifter telefon, kan følge holdet igen med holdkoden. Du kan se alle holdkoder under Arrangør → Hold. Hold, der tilmeldte sig før holdkoderne blev vist, får deres kode vist, så snart de åbner siden på deres telefon, ellers kan du lave en ny med **Ny kode**.
- Er holdene uenige om vinderen, vises kampen med rødt hos dig, og du afgør den.
- Et resultat kan rettes, så længe vinderen ikke er gået i gang med sin næste kamp.
- Sikkerhed: arrangør-koden holder gæster væk fra arrangørsiden, men databasen er åben for alle med linket. Det passer til en fest, ikke til noget med penge eller præmier af værdi.
- Vil du holde en ny turnering senere, kan du bruge **Slet alle hold og kampe**, eller ændre `tournamentId` i `config.js` for at starte på en frisk.
- Storskærmen viser et turneringstræ ("Turneringsplan") med arrangementets navn i midten. Træet udfyldes, efterhånden som runderne trækkes.
