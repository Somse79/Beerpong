// Indsæt din Firebase-konfiguration her (se VEJLEDNING.md).
// Så længe den er null, kører siden i demo-tilstand, hvor alt kun gemmes i den browser du bruger.
export const firebaseConfig = {
  apiKey: "AIzaSyB2yHfvQDLUe9N832kCrnHi80Bco0Tab8E",
  authDomain: "beerpong-3d68b.firebaseapp.com",
  projectId: "beerpong-3d68b",
  storageBucket: "beerpong-3d68b.firebasestorage.app",
  messagingSenderId: "876545278650",
  appId: "1:876545278650:web:1eae23c132740749597883"
};

// Skift navnet for at starte en helt ny turnering med en tom database, fx 'julefrokost-2026'.
export const tournamentId = 'main';

// Gendannelseskode: SHA-256 af 'recovery:' + koden (uden bindestreger). Koden selv står ingen steder her.
// Med den kan arrangørkoden altid nulstilles via "Glemt koden?" på arrangørsiden. Sæt til null for at slå det fra.
export const recoveryHash = 'ac7f4633c9e40b60774778bfc549011f882220b194e812b2a3fd359c9e79d5cf';
