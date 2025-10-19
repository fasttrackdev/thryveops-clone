const DOMAIN =
  (typeof process !== 'undefined' && (process.env.EXPO_PUBLIC_AUTH0_DOMAIN || process.env.VITE_AUTH0_DOMAIN)) ||
  'dev-imk3ks3pr5qozrin.us.auth0.com';

const CLIENT_ID =
  (typeof process !== 'undefined' && (process.env.EXPO_PUBLIC_AUTH0_CLIENT_ID || process.env.VITE_AUTH0_CLIENT_ID)) ||
  'dkh2RNHiHNuMEKHbMPVkHWzAMGSag3GQ';

const AUDIENCE =
  (typeof process !== 'undefined' && (process.env.EXPO_PUBLIC_AUTH0_AUDIENCE || process.env.VITE_AUTH0_AUDIENCE)) ||
  'https://thryveclubs.pro/api';

const SCOPE =
  (typeof process !== 'undefined' && (process.env.EXPO_PUBLIC_AUTH0_SCOPE || process.env.VITE_AUTH0_SCOPE)) ||
  'openid profile email offline_access';

export const auth0Config = {
  domain: DOMAIN,
  clientId: CLIENT_ID,
  audience: AUDIENCE,
  scope: SCOPE,
};

export default auth0Config;
