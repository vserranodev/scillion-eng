"use client";

import { useEffect, useState } from "react";
import {
  getCurrentUser,
  getStates,
  getParameters,
  simulateState,
  getPredictiveModels,
  trainPredictiveModel,
  predictPlayground,
  type PlaygroundPredictResponse,
  type PlaygroundModelRead,
  type StateRead,
} from "@/lib/api";

// ── Forecast table: variables × steps ────────────────────────────────────────
function ForecastTable({
  forecast,
  variableNames,
}: {
  forecast: PlaygroundPredictResponse;
  variableNames: string[];
}) {
  const steps = forecast.sequence;
  return (
    <div className="overflow-x-auto">
      <table className="text-[11px] border-collapse w-full">
        <thead>
          <tr>
            <th className="text-left text-white/30 font-mono pr-4 pb-2 sticky left-0 bg-[#0a0a0a]">variable</th>
            {steps.map((s) => (
              <th key={s.step} className="text-right text-white/30 font-mono px-2 pb-2 min-w-[72px]">
                t+{s.step}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {variableNames.map((name, vi) => (
            <tr key={name} className="border-t border-white/5">
              <td className="text-white/50 font-mono pr-4 py-1 sticky left-0 bg-[#0a0a0a] truncate max-w-[160px]" title={name}>
                {name}
              </td>
              {steps.map((s) => {
                const v = s.prediction[vi];
                return (
                  <td key={s.step} className="text-right font-mono text-white/80 px-2 py-1">
                    {v != null && isFinite(v) ? v.toPrecision(4) : "—"}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── UI helpers ────────────────────────────────────────────────────────────────
function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-xl p-5 bg-white/5 border border-white/8 flex flex-col gap-4">
      {children}
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-white/40 uppercase tracking-widest">{children}</p>;
}

// ── Page ──────────────────────────────────────────────────────────────────────
export default function TestingPage() {
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [states, setStates]         = useState<StateRead[]>([]);
  const [stateId, setStateId]       = useState<string>("");
  const [steps, setSteps]           = useState(60);
  const [nPredict, setNPredict]     = useState(15);
  const [defaultConstraints, setDefaultConstraints] = useState<Record<string, { min: number }>>({});
  const [loading, setLoading]       = useState(false);
  const [model, setModel]           = useState<PlaygroundModelRead | null>(null);
  const [forecast, setForecast]     = useState<PlaygroundPredictResponse | null>(null);
  const [simHistory, setSimHistory] = useState<Record<string, number[]> | null>(null);
  const [error, setError]           = useState<string | null>(null);

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_SUPERUSER_EMAIL) {
      setAuthorized(true);
      getStates().then(({ data: s }) => setStates((s as StateRead[]) ?? []));
      return;
    }
    getCurrentUser()
      .then(({ data }) => {
        const ok = !!(data as any)?.is_superuser;
        setAuthorized(ok);
        if (ok) getStates().then(({ data: s }) => setStates((s as StateRead[]) ?? []));
      })
      .catch(() => setAuthorized(false));
  }, []);

  // Mirror simulation-engine-card default: min:0 for all parameters
  useEffect(() => {
    if (!stateId) { setDefaultConstraints({}); return; }
    const id = parseInt(stateId);
    getParameters({ query: { state_id: id } }).then(({ data }) => {
      const c: Record<string, { min: number }> = {};
      for (const p of (data as any[]) ?? []) c[p.name] = { min: 0 };
      setDefaultConstraints(c);
    });
  }, [stateId]);

  if (authorized === null) return null;
  if (!authorized)
    return (
      <div className="flex h-screen items-center justify-center text-white/40 text-sm">
        Not authorized.
      </div>
    );

  async function runTrainAndPredict() {
    if (!stateId) return;
    setLoading(true);
    setError(null);
    setModel(null);
    setForecast(null);
    setSimHistory(null);
    try {
      // 1. Simulate
      const { data: simData, error: simErr } = await simulateState({
        body: {
          state_id: parseInt(stateId),
          steps,
          ...(Object.keys(defaultConstraints).length > 0 && { constraints: defaultConstraints }),
        },
      });
      if (simErr) throw new Error((simErr as any)?.detail ?? "Simulation failed");

      const history = (simData as any)?.history as Record<string, number[]> | undefined;
      if (history) setSimHistory(history);

      // 2. Train a model on this simulation — fetch latest sim ID to pass
      const { data: simsData } = await import("@/lib/api").then(m => m.getSimulations({ query: { state_id: parseInt(stateId) } }));
      const latestSimId = (simsData ?? []).sort((a, b) => b.id - a.id)[0]?.id;
      if (!latestSimId) throw new Error("No simulation found to train on");

      const { error: trainErr } = await trainPredictiveModel({
        body: {
          state_id: parseInt(stateId),
          name: `labs-test-${Date.now()}`,
          simulation_ids: [latestSimId],
        },
      });
      if (trainErr) throw new Error((trainErr as any)?.detail ?? "Training failed");

      // 3. Fetch the model that was just saved
      const { data: models, error: modErr } = await getPredictiveModels({ path: { state_id: parseInt(stateId) } });
      if (modErr) throw new Error((modErr as any)?.detail ?? "Could not load models");
      const latestModel = (models as PlaygroundModelRead[])?.sort((a, b) => b.id - a.id)[0];
      if (!latestModel) throw new Error("No model found after training");
      setModel(latestModel);

      // 3. Build input vector from step-0 of the simulation (initial conditions)
      // history values may be arrays of D realizations per step — take the first realization
      const step0Row = latestModel.parameter_names.map((n) => {
        const col = history?.[n];
        const v = col?.[0];
        return Array.isArray(v) ? (v[0] ?? 0) : (v ?? 0);
      });

      // 5. Predict n steps forward from step-0
      const { data: pred, error: predErr } = await predictPlayground({
        body: {
          predictive_model_id: latestModel.id,
          input_vector: [step0Row],
          n_steps: nPredict,
        },
      });
      if (predErr) throw new Error((predErr as any)?.detail ?? "Prediction failed");
      setForecast(pred as PlaygroundPredictResponse);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen p-8 text-white" style={{ background: "var(--bg-base, #0a0a0a)" }}>
      <div className="max-w-5xl mx-auto flex flex-col gap-8">

        <div>
          <p className="text-xs text-white/30 uppercase tracking-widest mb-1">Labs</p>
          <h1 className="text-2xl font-semibold">ScillionNetwork · Simulation continuity test</h1>
          <p className="text-sm text-white/40 mt-1">
            Simulate a state, train an analytic predictive model, then predict forward from step 0 — verify predictions continue the trajectory.
          </p>
        </div>

        <Panel>
          <Label>Configuration</Label>
          <div className="flex items-end gap-5 flex-wrap">
            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40">State</label>
              <select value={stateId} onChange={(e) => setStateId(e.target.value)}
                className="rounded-lg px-3 py-2 text-sm bg-white/5 border border-white/10 outline-none focus:border-white/30">
                <option value="">Select…</option>
                {states.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40">Sim steps — {steps}</label>
              <input type="range" min={20} max={1000} step={10} value={steps}
                onChange={(e) => setSteps(parseInt(e.target.value))} className="w-36" />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs text-white/40">Predict steps — {nPredict}</label>
              <input type="range" min={5} max={100} step={5} value={nPredict}
                onChange={(e) => setNPredict(parseInt(e.target.value))} className="w-36" />
            </div>
            <button onClick={runTrainAndPredict} disabled={loading || !stateId}
              className="px-5 py-2 rounded-lg text-sm font-medium bg-white/8 hover:bg-white/14 disabled:opacity-30 transition-colors">
              {loading ? "Running…" : "Simulate + Train + Predict"}
            </button>
          </div>
        </Panel>

        {error && <p className="text-sm text-red-400/80">{error}</p>}

        {model && (
          <div className="text-xs text-white/30 font-mono">
            model #{model.id} · {model.parameter_names.length} vars · {model.steps_trained_on} steps · loss {model.final_loss?.toFixed(6) ?? "—"}
          </div>
        )}

        {forecast && model && (
          <Panel>
            <Label>Forecast — {forecast.n_steps} steps from t=0 initial conditions</Label>
            <p className="text-xs text-white/25">
              Compare these values against the simulation history to verify the model continues the trajectory.
            </p>
            <ForecastTable forecast={forecast} variableNames={model.parameter_names} />
          </Panel>
        )}

        {simHistory && model && forecast && (
          <Panel>
            <Label>Simulation history — first {Math.min(nPredict, 20)} steps (ground truth)</Label>
            <div className="overflow-x-auto">
              <table className="text-[11px] border-collapse w-full">
                <thead>
                  <tr>
                    <th className="text-left text-white/30 font-mono pr-4 pb-2 sticky left-0 bg-[#0a0a0a]">variable</th>
                    {Array.from({ length: Math.min(nPredict, (Object.values(simHistory)[0]?.length ?? 0)) }, (_, i) => (
                      <th key={i} className="text-right text-white/30 font-mono px-2 pb-2 min-w-[72px]">t+{i + 1}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {model.parameter_names.map((name) => {
                    const col = simHistory[name];
                    return (
                      <tr key={name} className="border-t border-white/5">
                        <td className="text-white/50 font-mono pr-4 py-1 sticky left-0 bg-[#0a0a0a] truncate max-w-[160px]" title={name}>
                          {name}
                        </td>
                        {Array.from({ length: Math.min(nPredict, col?.length ?? 0) }, (_, i) => {
                          const raw = col?.[i + 1];
                          const val = Array.isArray(raw) ? (raw[0] ?? null) : raw ?? null;
                          return (
                            <td key={i} className="text-right font-mono text-white/80 px-2 py-1">
                              {val != null && isFinite(val) ? val.toPrecision(4) : "—"}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        )}

      </div>
    </div>
  );
}
