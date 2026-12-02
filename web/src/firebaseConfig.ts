/**
 * Firebase 웹 앱 설정값. 공개되어도 되는 값이다(브라우저에 그대로 내려간다).
 * 데이터 접근은 Firestore 보안 규칙(`firestore.rules`: 본인 uid 문서만)으로 막는다.
 * 요금제는 무료(Spark): Auth + Firestore만 쓰고 Cloud Storage는 쓰지 않는다.
 */
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBsPlyd96L5HWLPxr0AbQ8RnxyZodBfrLE',
  authDomain: 'pixel-forge-b8b5c.firebaseapp.com',
  projectId: 'pixel-forge-b8b5c',
  storageBucket: 'pixel-forge-b8b5c.firebasestorage.app',
  messagingSenderId: '397824587864',
  appId: '1:397824587864:web:de3b3f90cdf04215fc722d',
} as const;
