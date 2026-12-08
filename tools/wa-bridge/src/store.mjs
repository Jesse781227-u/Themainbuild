// Firestore through the Admin SDK. The bridge is a Node process (not the Worker), so it can use the
// friendlier library — it reads and writes the same collections the API does.
import { readFileSync } from 'node:fs';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

export function openStore({ credentialsPath }) {
  const serviceAccount = JSON.parse(readFileSync(credentialsPath, 'utf8'));
  const app = getApps()[0] ?? initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
  return getFirestore(app);
}
