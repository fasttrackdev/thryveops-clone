import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

const defaultValue = {
  siteRole: null,
  memberships: [],
  setAccess: () => {},
  resetAccess: () => {},
};

const AccessContext = createContext(defaultValue);

export const AccessProvider = ({ children }) => {
  const [state, setState] = useState({ siteRole: null, memberships: [] });

  const setAccess = useCallback((next) => {
    setState((prev) => {
      if (typeof next === 'function') {
        return next(prev);
      }
      return { ...prev, ...next };
    });
  }, []);

  const resetAccess = useCallback(() => setState({ siteRole: null, memberships: [] }), []);

  const value = useMemo(
    () => ({ siteRole: state.siteRole, memberships: state.memberships, setAccess, resetAccess }),
    [state, setAccess, resetAccess]
  );

  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
};

export const useAccess = () => useContext(AccessContext);

export default AccessContext;
