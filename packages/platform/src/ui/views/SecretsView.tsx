/**
 * Secrets tab for `~/.notch/secrets.yaml` with masked listing by default,
 * explicit per-key Reveal (`POST /api/secrets/reveal`), copy-reference button,
 * and atomic `0o600` save (`PUT /api/secrets`).
 *
 * @module @notch/platform/ui/views
 */

import { useCallback, useEffect, useState } from "preact/hooks";
import type { ISecretEntrySummary } from "../../types/index.ts";
import { fetchSecrets, revealSecret, saveSecrets } from "../api/index.ts";
import { useEditor } from "../state/index.ts";

export function SecretsView() {
  const { showToast } = useEditor();
  const [secretsPath, setSecretsPath] = useState("~/.notch/secrets.yaml");
  const [entries, setEntries] = useState<ISecretEntrySummary[]>([]);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [newService, setNewService] = useState("");
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSecrets();
      setSecretsPath(res.path);
      setEntries(res.entries);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load secrets");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const idOf = (service: string, key: string) => `${service}.${key}`;

  const handleReveal = async (service: string, key: string) => {
    const id = idOf(service, key);
    if (id in revealed) {
      setRevealed((prev) => {
        const { [id]: _drop, ...rest } = prev;
        return rest;
      });
      return;
    }
    try {
      const res = await revealSecret(service, key);
      if (res.ok && res.value !== undefined) {
        setRevealed((prev) => ({ ...prev, [id]: res.value! }));
      } else {
        showToast(res.error ?? "Failed to reveal secret");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Reveal failed");
    }
  };

  const buildFullMap = async (
    mutate: (map: Record<string, Record<string, string>>) => void,
  ) => {
    const map: Record<string, Record<string, string>> = {};
    for (const entry of entries) {
      const id = idOf(entry.service, entry.key);
      let val = revealed[id];
      if (val === undefined) {
        const r = await revealSecret(entry.service, entry.key);
        if (!r.ok || r.value === undefined) continue;
        val = r.value;
      }
      map[entry.service] = map[entry.service] ?? {};
      map[entry.service]![entry.key] = val;
    }
    mutate(map);
    const updated = await saveSecrets({ secrets: map });
    setEntries(updated.entries);
  };

  const handleAdd = async (e: Event) => {
    e.preventDefault();
    const service = newService.trim();
    const key = newKey.trim();
    if (!service || !key) {
      showToast("Service and key are required");
      return;
    }
    try {
      await buildFullMap((map) => {
        map[service] = map[service] ?? {};
        map[service]![key] = newValue;
      });
      setNewService("");
      setNewKey("");
      setNewValue("");
      showToast(`Saved $secrets.${service}.${key}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Save failed");
    }
  };

  const handleDelete = async (service: string, key: string) => {
    try {
      await buildFullMap((map) => {
        if (map[service]) {
          delete map[service]![key];
          if (Object.keys(map[service]!).length === 0) delete map[service];
        }
      });
      setRevealed((prev) => {
        const { [idOf(service, key)]: _drop, ...rest } = prev;
        return rest;
      });
      showToast(`Removed ${service}.${key}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Delete failed");
    }
  };

  return (
    <div class="page-view">
      <div class="page-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "16px",
          }}
        >
          <div>
            <h2 style={{ margin: "0 0 4px", fontSize: "20px" }}>Secrets</h2>
            <div class="form-hint">
              Manage credentials referenced via <code>$secrets</code> in your
              workflows. Saved locally in <code>{secretsPath}</code>.
            </div>
          </div>
          <button
            type="button"
            class="btn btn-sm"
            disabled={loading}
            onClick={() => void load()}
          >
            Refresh
          </button>
        </div>

        <form
          onSubmit={(e) => void handleAdd(e)}
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr 2fr auto",
            gap: "8px",
            marginBottom: "18px",
          }}
        >
          <input
            class="field-input"
            placeholder="service (e.g. discord)"
            value={newService}
            onInput={(e) => setNewService((e.target as HTMLInputElement).value)}
          />
          <input
            class="field-input"
            placeholder="key (e.g. webhook)"
            value={newKey}
            onInput={(e) => setNewKey((e.target as HTMLInputElement).value)}
          />
          <input
            class="field-input"
            type="password"
            placeholder="secret value"
            value={newValue}
            onInput={(e) => setNewValue((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="btn btn-primary">
            Save
          </button>
        </form>

        {entries.length === 0 ? (
          <div class="form-hint">No secrets configured yet.</div>
        ) : (
          <table class="data-table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Key</th>
                <th>Value</th>
                <th>Reference</th>
                <th style={{ width: "180px" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const id = idOf(entry.service, entry.key);
                const isShown = id in revealed;
                return (
                  <tr key={id}>
                    <td>{entry.service}</td>
                    <td>{entry.key}</td>
                    <td style={{ fontFamily: "var(--font-family-mono)" }}>
                      {isShown ? revealed[id] : "••••••••••••"}
                    </td>
                    <td>
                      <code style={{ fontSize: "13px" }}>
                        {entry.reference}
                      </code>
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: "4px" }}>
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() =>
                            void handleReveal(entry.service, entry.key)
                          }
                        >
                          {isShown ? "Hide" : "Reveal"}
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm"
                          onClick={() => {
                            void navigator.clipboard.writeText(entry.reference);
                            showToast(`Copied ${entry.reference}`);
                          }}
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          class="btn btn-sm btn-ghost"
                          onClick={() =>
                            void handleDelete(entry.service, entry.key)
                          }
                        >
                          ✕
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
