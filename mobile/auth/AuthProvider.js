// AuthProvider.js
import React from 'react';
import { Platform } from 'react-native';
import { Auth0Provider } from '@auth0/auth0-react';
import { auth0Config } from '../config/auth0';

// Build-time envs first, then fallback to runtime origin for web dev
const SITE_URL =
  (typeof process !== 'undefined' && (process.env.EXPO_PUBLIC_SITE_URL || process.env.VITE_SITE_URL)) ||
  (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:8081'); // final fallback

export const AuthProvider = ({ children }) => {
  if (Platform.OS !== 'web') return children; // native handled elsewhere
  return (
    <Auth0Provider
      domain={auth0Config.domain}
      clientId={auth0Config.clientId}
      authorizationParams={{
        redirect_uri: `${SITE_URL}/auth/callback`,
        audience: auth0Config.audience,
        scope: auth0Config.scope,
      }}
      cacheLocation="localstorage"
      useRefreshTokens
      useCookiesForTransactions
    >
      {children}
    </Auth0Provider>
  );
};
