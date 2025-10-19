// Callback.js
import { useEffect } from 'react';
import { useAuth0 } from '@auth0/auth0-react';

export default function Callback() {
  const { handleRedirectCallback } = useAuth0();
  useEffect(() => {
    (async () => {
      await handleRedirectCallback();
      window.history.replaceState({}, '', '/'); // go home (or saved returnTo)
    })();
  }, [handleRedirectCallback]);
  return null;
}
