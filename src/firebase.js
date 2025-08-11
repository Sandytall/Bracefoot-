import { initializeApp } from "firebase/app";
import { getDatabase, ref, set, get, child } from "firebase/database";


// Replace with your actual Firebase config from Step 2
const firebaseConfig = {
    apiKey: "AIzaSyBMwERbH3CajT3vRS7HsOPWE_xRIBs4zPE",
    authDomain: "bracefoot.firebaseapp.com",
    databaseURL: "https://bracefoot-default-rtdb.asia-southeast1.firebasedatabase.app/",
    projectId: "bracefoot",
    storageBucket: "bracefoot.firebasestorage.app",
    messagingSenderId: "465342793157",
    appId: "1:465342793157:web:fcf05f107e6e66cd2df7ac",
    measurementId: "G-E418YV14GG"
  };

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Get Realtime Database instance
export const database = getDatabase(app);
export { database, ref, set, get, child };