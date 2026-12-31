# Test

Kræver Node 22 og Java 21. Kør i roden af projektet (installerer kun til test, `node_modules` skal ikke gemmes i git):

```
npm i --no-save --legacy-peer-deps firebase@13.4.0 @firebase/rules-unit-testing firebase-tools@14
npx firebase emulators:exec --only firestore --project demo-beerpong "node --test test/rules.test.mjs"
node --test test/koe.test.mjs
```

Projektnavnet `demo-…` gør, at testen aldrig rammer den rigtige database.
