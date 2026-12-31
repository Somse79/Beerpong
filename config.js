// Indsæt din Firebase-konfiguration her (se VEJLEDNING.md).
// Så længe den er null, kører siden i demo-tilstand, hvor alt kun gemmes i den browser du bruger.
export const firebaseConfig = {
  apiKey: "AIzaSyAVPsig_4cger17zFhRuAv3Dqes_x18zBU",
  authDomain: "beerpong-a8208.firebaseapp.com",
  projectId: "beerpong-a8208",
  storageBucket: "beerpong-a8208.firebasestorage.app",
  messagingSenderId: "548726466101",
  appId: "1:548726466101:web:da80368117a9bad64db37c"
};

// Skift navnet for at starte en helt ny turnering med en tom database, fx 'julefrokost-2026'.
export const tournamentId = 'main';

// Arrangørkoden er adgangskoden til en Firebase-konto, og gendannelseskoden er adgangskoden til
// kontoen recoveryEmail herunder. Ingen af dem står her (se VEJLEDNING.md).
// Skal være den samme adresse som i firestore.rules. Den findes ikke i virkeligheden (det manglende g er med vilje).
export const recoveryEmail = 'endannelse@beerpong-a8208.firebaseapp.com';
