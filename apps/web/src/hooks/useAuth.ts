import { useCallback, useEffect, useState } from "react";
import { api, getApiKey, setApiKey } from "../api";

export function useAuth() {
  const [ready, setReady] = useState(false);
  const [required, setRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await api.authCheck();
      setRequired(result.required);
      setAuthenticated(!result.required || result.ok);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setAuthenticated(false);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(
    async (key: string) => {
      setApiKey(key.trim());
      setReady(false);
      await refresh();
    },
    [refresh]
  );

  const logout = useCallback(() => {
    setApiKey(null);
    setAuthenticated(!required);
    void refresh();
  }, [refresh, required]);

  return {
    ready,
    required,
    authenticated,
    error,
    key: getApiKey(),
    login,
    logout,
    refresh,
  };
}
