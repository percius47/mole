import { useState, type FormEvent } from "react";

export function AuthGate(props: {
  error: string | null;
  onLogin: (key: string) => Promise<void>;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return;
    setBusy(true);
    setLocalError(null);
    try {
      await props.onLogin(key.trim());
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <div className="brand-mark lg">M</div>
        <h1>Unlock the burrow</h1>
        <p>This Mole instance requires an API key. The key stays in sessionStorage for this tab.</p>
        <label>
          MOLE_API_KEY
          <input
            type="password"
            autoFocus
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="paste key"
          />
        </label>
        {(localError || props.error) && <div className="banner error">{localError || props.error}</div>}
        <button className="btn primary" disabled={busy || !key.trim()}>
          {busy ? "Checking…" : "Enter"}
        </button>
      </form>
    </div>
  );
}
