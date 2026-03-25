import { useState, useEffect, useCallback, useRef } from 'react';
import {
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
  LineChart, Line, ReferenceLine,
} from 'recharts';

interface MetricPayload {
  energy_j: number;
  carbon_g: number;
  duration_s: number;
  output: string;
  error: string;
  filename: string;
  line_power: Record<string, number>;
  line_power_min: number;
  line_power_max: number;
}

interface ChartDataPoint {
  timeLabel: string;
  power: number;
  gpu: number;
  temp: number;
}

interface AuditRecord {
  timestamp: number;
  carbon_g: number;
  energy_j: number;
}

function App() {
  const [loading, setLoading] = useState(false);
  const [metrics, setMetrics] = useState<MetricPayload | null>(null);
  const [data, setData] = useState<ChartDataPoint[]>([]);
  const [filename, setFilename] = useState('unknown.py');

  const [prediction, setPrediction] = useState<{
    predicted_carbon_g: number;
    confidence_interval: [number, number];
    features: Record<string, number>;
  } | null>(null);
  const [predLoading, setPredLoading] = useState(false);
  const predLoadingRef = useRef(false);

  const [budgetG, setBudgetG] = useState<number | null>(null);
  const [budgetInput, setBudgetInput] = useState('');
  const [budgetSaved, setBudgetSaved] = useState(false);
  const [historyData, setHistoryData] = useState<AuditRecord[]>([]);

  const [vCpu, setVCpu] = useState(0.1);
  const [memory, setMemory] = useState(256);
  const [gridIntensity, setGridIntensity] = useState(680);
  const [gridSource, setGridSource] = useState<'live' | 'fallback'>('fallback');

  const [auditedCode, setAuditedCode] = useState<string[]>([]);
  const [openSections, setOpenSections] = useState<Set<string>>(new Set(['telemetry']));

  // ── Accordion ──────────────────────────────────────────────────
  const toggleSection = useCallback((id: string) => {
    setOpenSections(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // ── Data fetchers ──────────────────────────────────────────────
  const fetchBudget = useCallback(async (fn: string) => {
    try {
      const res = await fetch(`http://localhost:8000/budget?filename=${encodeURIComponent(fn)}`);
      const d = await res.json();
      setBudgetG(d.budget_g ?? null);
      if (d.budget_g != null) setBudgetInput(String(d.budget_g));
    } catch { /* backend unavailable */ }
  }, []);

  const fetchHistory = useCallback(async (fn: string) => {
    try {
      const res = await fetch(`http://localhost:8000/history?filename=${encodeURIComponent(fn)}`);
      const json = await res.json();
      setHistoryData([...json.history].reverse());
    } catch { /* backend unavailable */ }
  }, []);

  const saveBudget = async () => {
    const val = parseFloat(budgetInput);
    if (isNaN(val) || val <= 0) return;
    try {
      await fetch('http://localhost:8000/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, budget_g: val }),
      });
      setBudgetG(val);
      setBudgetSaved(true);
      setTimeout(() => setBudgetSaved(false), 2000);
    } catch { /* backend unavailable */ }
  };

  const fetchGridIntensity = async () => {
    try {
      const res = await fetch('http://localhost:8000/grid-intensity');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      setGridIntensity(Math.round(d.grid_intensity_g_per_kwh));
      setGridSource(d.source === 'live' ? 'live' : 'fallback');
    } catch {
      setGridSource('fallback');
    }
  };

  // ── Effects ────────────────────────────────────────────────────
  useEffect(() => {
    fetchGridIntensity();
    const interval = setInterval(fetchGridIntensity, 300_000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const message = event.data;
      const now = new Date();
      const timeLabel = now.toLocaleTimeString([], {
        hour12: false,
        second: '2-digit',
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        fractionalSecondDigits: 1 as any,
      });

      if (message.type === 'onLoading') {
        setLoading(true);
        setData([]);
        setMetrics(null);
      } else if (message.type === 'onPoint') {
        const payload = message.payload;
        if (payload && typeof payload.power_w === 'number') {
          setData((prev: ChartDataPoint[]) => [
            ...prev.slice(-40),
            { timeLabel, power: payload.power_w, gpu: payload.gpu_util || 0, temp: payload.cpu_temp || 45.0 },
          ]);
        }
      } else if (message.type === 'onCodeChange') {
        console.log('[eco-code] onCodeChange received, lines:', message.value.code.split('\n').length);
        setAuditedCode(message.value.code.split('\n'));
        if (predLoadingRef.current) return;
        const fetchPred = async (code: string) => {
          predLoadingRef.current = true;
          setPredLoading(true);
          try {
            const res = await fetch('http://localhost:8000/predict', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code }),
            });
            if (res.ok) {
              const predData = await res.json();
              console.log('[eco-code] Prediction result:', predData);
              setPrediction(predData);
            }
          } catch (e) {
            console.error('[eco-code] Prediction fetch failed:', e);
          } finally {
            predLoadingRef.current = false;
            setPredLoading(false);
          }
        };
        fetchPred(message.value.code);
      } else if (message.type === 'onReport') {
        setPrediction(null);
        setPredLoading(false);
        predLoadingRef.current = false;
        setLoading(false);
        setMetrics(message.payload);
        const fn: string = message.payload?.filename ?? 'unknown.py';
        setFilename(fn);
        fetchBudget(fn);
        fetchHistory(fn);
      } else if (message.type === 'onError') {
        setLoading(false);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [fetchBudget, fetchHistory]);

  // Must run AFTER the message listener effect above so onCodeChange can be
  // processed. 500ms delay also gives the extension host time to be ready.
  useEffect(() => {
    const timer = setTimeout(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).vscode?.postMessage({ type: 'requestCode' });
    }, 500);
    return () => clearTimeout(timer);
  }, []);

  // ── Actions ────────────────────────────────────────────────────
  const runAudit = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vscodeAPI = (window as any).vscode;
    if (vscodeAPI) {
      vscodeAPI.postMessage({ type: 'onAudit', vCpu, memory, gridIntensity: 0 });
    }
  };

  const downloadManifest = () => {
    if (!metrics) return;
    const blob = new Blob([JSON.stringify(metrics, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sustainability_manifest_${Date.now()}.json`;
    a.click();
  };

  // ── Section accordion component ────────────────────────────────
  const Section = ({
    id, title, badge, children,
  }: {
    id: string;
    title: string;
    badge?: React.ReactNode;
    children: React.ReactNode;
  }) => {
    const isOpen = openSections.has(id);
    return (
      <div style={{ borderBottom: '1px solid var(--vscode-textSeparator-foreground)' }}>
        <div
          className="eco-section-hdr"
          onClick={() => toggleSection(id)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '6px 8px', cursor: 'pointer',
            borderBottom: '1px solid var(--vscode-textSeparator-foreground)',
          }}
        >
          <span style={{
            fontSize: 10, fontWeight: 600, textTransform: 'uppercase',
            letterSpacing: '0.08em', color: 'var(--vscode-descriptionForeground)',
            display: 'flex', alignItems: 'center', gap: 6,
          }}>
            {title}
            {badge}
          </span>
          <span style={{ fontSize: 10, color: 'var(--vscode-descriptionForeground)' }}>
            {isOpen ? '▾' : '▸'}
          </span>
        </div>
        {isOpen && (
          <div style={{ padding: 8 }}>
            {children}
          </div>
        )}
      </div>
    );
  };

  // ── Derived trace data ─────────────────────────────────────────
  // Build from line_power keys; filter lines that have no source mapping so
  // "LINE 15" placeholders never appear for Python cleanup lines beyond the file.
  const lpMin = metrics?.line_power_min ?? 0;
  const lpMax = metrics?.line_power_max ?? 0;
  const lpRange = Number(lpMax) - Number(lpMin);
  const isMockTelemetry = metrics !== null && Number(lpMax) === Number(lpMin);

  const heatLines = metrics?.line_power
    ? Object.entries(metrics.line_power)
        .map(([lineNumStr, powerW]) => ({
          lineNum: parseInt(lineNumStr),
          powerW,
          sourceText: auditedCode[parseInt(lineNumStr) - 1] ?? null,
        }))
        .filter(({ sourceText }) => sourceText !== null)
        .sort((a, b) => a.lineNum - b.lineNum)
    : [];

  // ── History stats ──────────────────────────────────────────────
  const histVals = historyData.map(h => h.carbon_g);
  const histAvg  = histVals.length ? histVals.reduce((a, b) => a + b, 0) / histVals.length : 0;
  const histBest  = histVals.length ? Math.min(...histVals) : 0;
  const histWorst = histVals.length ? Math.max(...histVals) : 0;

  // ── Shared micro-styles ────────────────────────────────────────
  const muted: React.CSSProperties = { color: 'var(--vscode-descriptionForeground)' };
  const mono: React.CSSProperties  = { fontFamily: 'var(--vscode-editor-font-family), monospace' };
  const card: React.CSSProperties  = {
    background: 'var(--vscode-editor-background)',
    border: '1px solid var(--vscode-textSeparator-foreground)',
    borderRadius: 4, padding: 8,
    display: 'flex', flexDirection: 'column', alignItems: 'center',
  };
  const labelStyle: React.CSSProperties = {
    fontSize: 9, textTransform: 'uppercase', letterSpacing: '0.08em',
    ...muted, marginBottom: 3,
  };
  const formatCarbon = (g: number): string => {
    if (g < 0.00001) return '< 0.00001';
    if (g < 0.001)   return g.toFixed(6);
    if (g < 0.1)     return g.toFixed(4);
    return g.toFixed(3);
  };

  const tooltipStyle: React.CSSProperties = {
    background: 'var(--vscode-editor-background)',
    border: '1px solid var(--vscode-textSeparator-foreground)',
    fontSize: 10, color: 'var(--vscode-foreground)',
    padding: '3px 6px', borderRadius: 2,
  };

  // ── Render ─────────────────────────────────────────────────────
  return (
    <div style={{
      fontFamily: 'var(--vscode-font-family)',
      fontSize: 'var(--vscode-font-size)',
      color: 'var(--vscode-foreground)',
      background: 'var(--vscode-sideBar-background)',
      minHeight: '100vh',
      display: 'flex', flexDirection: 'column',
      overflowX: 'hidden',
    }}>

      {/* ── SECTION 1: TOP BAR ──────────────────────────────────── */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 10,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '4px 8px',
        background: 'var(--vscode-sideBar-background)',
        borderBottom: '1px solid var(--vscode-textSeparator-foreground)',
      }}>
        <span style={{ fontSize: 10, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', ...muted }}>
          ECO-CODE
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Grid intensity badge */}
          <div style={{
            display: 'flex', alignItems: 'center', gap: 5, fontSize: 10,
            border: '1px solid var(--vscode-textSeparator-foreground)',
            borderRadius: 3, padding: '2px 8px',
          }}>
            {gridSource === 'live' ? (
              <>
                <span className="eco-grid-dot" />
                <span style={{ color: 'var(--vscode-charts-green)' }}>{gridIntensity} g/kWh · IN-SO · Live</span>
              </>
            ) : (
              <>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--vscode-descriptionForeground)', opacity: 0.4, display: 'inline-block', flexShrink: 0 }} />
                <span style={muted}>{gridIntensity} g/kWh · Estimate</span>
              </>
            )}
          </div>
          {/* Export icon button */}
          <button
            onClick={downloadManifest}
            disabled={!metrics}
            title="Export Manifest"
            className="eco-icon-btn"
            style={{
              background: 'none', border: 'none',
              cursor: metrics ? 'pointer' : 'default',
              color: 'var(--vscode-descriptionForeground)',
              padding: '2px 5px', fontSize: 14, lineHeight: 1,
              opacity: metrics ? 0.75 : 0.25, borderRadius: 3,
            }}
          >↓</button>
        </div>
      </div>

      {/* Loading progress bar */}
      {loading && (
        <div style={{ height: 2, width: '100%', overflow: 'hidden', position: 'relative' }}>
          <div className="eco-progress" style={{ height: '100%', background: 'var(--vscode-button-background)', position: 'absolute', width: '30%' }} />
        </div>
      )}

      {/* ── SECTION 2: ML PREDICTION BANNER ─────────────────────── */}
      {predLoading ? (
        <div className="eco-shimmer" style={{ height: 52, margin: 8, borderRadius: 4 }} />
      ) : prediction ? (
        <div style={{
          margin: 8, padding: '8px 12px',
          background: 'var(--vscode-inputValidation-warningBackground)',
          border: '1px solid var(--vscode-inputValidation-warningBorder)',
          borderRadius: 4, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
        }}>
          <div>
            <div style={{ fontSize: 9, letterSpacing: '0.06em', textTransform: 'uppercase', ...muted, marginBottom: 2 }}>
              Pre-Run Estimate
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--vscode-charts-yellow)', ...mono }}>
              ~{formatCarbon(Math.max(prediction.predicted_carbon_g, 0))}g CO₂
            </div>
            <div style={{ fontSize: 9, ...muted, ...mono }}>
              [{formatCarbon(prediction.confidence_interval[0])} – {formatCarbon(prediction.confidence_interval[1])}]
            </div>
          </div>
          <div style={{ fontSize: 9, ...muted, ...mono, textAlign: 'right' }}>
            {Object.entries(prediction.features)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 2)
              .map(([k, v]) => <div key={k}>{k}: {v}</div>)}
          </div>
        </div>
      ) : null}

      {/* ── SECTION 3: RUN BUTTON ────────────────────────────────── */}
      <div style={{ padding: 8 }}>
        <button
          onClick={runAudit}
          disabled={loading}
          className="eco-run-btn"
          style={{
            width: '100%', padding: '8px 12px',
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
            background: 'var(--vscode-button-background)',
            color: 'var(--vscode-button-foreground)',
            border: 'none', borderRadius: 2,
            cursor: loading ? 'not-allowed' : 'pointer',
            fontSize: 11, fontWeight: 600, textTransform: 'uppercase',
            letterSpacing: '0.08em', fontFamily: 'var(--vscode-font-family)',
            opacity: loading ? 0.7 : 1,
          }}
        >
          {loading ? (
            <>
              <span className="eco-spin" style={{ fontSize: 13, lineHeight: 1 }}>⟳</span>
              <span>Auditing<span className="eco-dots" /></span>
            </>
          ) : '▶  Run Carbon Audit'}
        </button>
      </div>

      {/* ── SECTION 4: HARDWARE TELEMETRY ───────────────────────── */}
      <Section id="telemetry" title="Hardware Telemetry">
        {/* 3-column metric cards */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginBottom: 10 }}>
          <div style={card}>
            <div style={labelStyle}>Energy</div>
            <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--vscode-charts-blue)', ...mono }}>
              {metrics ? metrics.energy_j.toFixed(2) : '—'}
            </div>
            <div style={{ fontSize: 9, ...muted, marginTop: 1 }}>J</div>
          </div>
          <div style={card}>
            <div style={labelStyle}>Carbon</div>
            <div style={{
              fontSize: 16, fontWeight: 600, ...mono,
              color: (metrics && budgetG != null && metrics.carbon_g > budgetG)
                ? 'var(--vscode-charts-red)'
                : 'var(--vscode-charts-green)',
            }}>
              {metrics ? formatCarbon(metrics.carbon_g) : '—'}
            </div>
            <div style={{ fontSize: 9, ...muted, marginTop: 1 }}>g CO₂</div>
          </div>
          <div style={card}>
            <div style={labelStyle}>Duration</div>
            <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--vscode-charts-yellow)', ...mono }}>
              {metrics ? metrics.duration_s.toFixed(2) : '—'}
            </div>
            <div style={{ fontSize: 9, ...muted, marginTop: 1 }}>s</div>
          </div>
        </div>

        {/* Live power chart */}
        <div style={{ height: 80, width: '100%' }}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="2 4" stroke="var(--vscode-textSeparator-foreground)" vertical={false} opacity={0.25} />
              <XAxis dataKey="timeLabel" hide />
              <YAxis hide />
              <Tooltip
                contentStyle={tooltipStyle}
                cursor={{ stroke: 'var(--vscode-foreground)', strokeWidth: 1, opacity: 0.2 }}
              />
              <Area type="monotone" dataKey="power" stroke="var(--vscode-charts-blue)" fill="var(--vscode-charts-blue)" fillOpacity={0.3} isAnimationActive={false} name="Power (W)" />
              <Area type="monotone" dataKey="gpu"   stroke="var(--vscode-charts-green)" fill="var(--vscode-charts-green)" fillOpacity={0.2} isAnimationActive={false} name="GPU (%)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
        {/* Chart legend */}
        <div style={{ display: 'flex', gap: 14, marginTop: 5, fontSize: 9, ...muted }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 14, height: 2, background: 'var(--vscode-charts-blue)', display: 'inline-block', borderRadius: 1 }} />
            Power (W)
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 14, height: 2, background: 'var(--vscode-charts-green)', display: 'inline-block', borderRadius: 1 }} />
            GPU (%)
          </span>
        </div>
      </Section>

      {/* ── SECTION 5: LINE-LEVEL TRACE ─────────────────────────── */}
      <Section
        id="trace"
        title="Line-Level Trace"
        badge={heatLines.length > 0 ? (
          <span style={{ fontSize: 9, fontWeight: 400, ...muted, opacity: 0.7 }}>
            ({heatLines.length} lines)
          </span>
        ) : undefined}
      >
        {heatLines.length === 0 ? (
          <div style={{ fontSize: 10, ...muted, fontStyle: 'italic', padding: '4px 0' }}>
            Run an audit on a file with loops to see the heatmap
          </div>
        ) : (
          <>
            {heatLines.map(({ lineNum, powerW, sourceText }, i) => {
              let tier: 'hot' | 'warm' | 'cool' = 'cool';
              if (lpRange > 0) {
                const heat = (powerW - lpMin) / lpRange;
                if (heat >= 0.66) tier = 'hot';
                else if (heat >= 0.33) tier = 'warm';
              }

              const dotColor = tier === 'hot'
                ? 'var(--vscode-charts-orange)'
                : tier === 'warm'
                  ? 'var(--vscode-charts-yellow)'
                  : 'var(--vscode-charts-green)';

              const textColor = tier === 'hot'
                ? 'var(--vscode-charts-orange)'
                : tier === 'warm'
                  ? 'var(--vscode-charts-yellow)'
                  : 'var(--vscode-descriptionForeground)';

              const rowBg = tier === 'hot'
                ? 'color-mix(in srgb, var(--vscode-charts-orange) 8%, transparent)'
                : tier === 'warm'
                  ? 'color-mix(in srgb, var(--vscode-charts-yellow) 5%, transparent)'
                  : 'transparent';

              return (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 2px', background: rowBg, borderRadius: 2 }}>
                  <span style={{ fontSize: 9, ...muted, ...mono, width: 24, textAlign: 'right', flexShrink: 0 }}>
                    {lineNum}
                  </span>
                  <span style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor, flexShrink: 0 }} />
                  <span style={{ fontSize: 10, ...mono, color: textColor, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {sourceText}
                  </span>
                </div>
              );
            })}
            <div style={{ display: 'flex', gap: 12, marginTop: 8, fontSize: 9, ...muted, borderTop: '1px solid var(--vscode-textSeparator-foreground)', paddingTop: 6 }}>
              <span>🔴 High (&gt;{lpMax.toFixed(2)}W)</span>
              <span>🟡 Elevated</span>
              <span>🟢 Normal (&lt;{lpMin.toFixed(2)}W)</span>
            </div>
            {isMockTelemetry && (
              <div style={{ fontSize: 9, ...muted, marginTop: 6, fontStyle: 'italic', opacity: 0.7 }}>
                Mock telemetry active — enable powermetrics for real heat variation
              </div>
            )}
          </>
        )}
      </Section>

      {/* ── SECTION 6: CARBON BUDGET ────────────────────────────── */}
      <Section id="budget" title="Carbon Budget">
        {/* Status banner — only when a result and budget both exist */}
        {metrics && budgetG != null && (
          metrics.carbon_g > budgetG ? (
            <div style={{
              marginBottom: 8, padding: '6px 10px',
              background: 'var(--vscode-inputValidation-errorBackground)',
              border: '1px solid var(--vscode-inputValidation-errorBorder)',
              borderRadius: 3, fontSize: 11, ...mono,
              color: 'var(--vscode-foreground)',
            }}>
              ⚠ Over budget by {formatCarbon(metrics.carbon_g - budgetG)}g CO₂
            </div>
          ) : (
            <div style={{
              marginBottom: 8, padding: '6px 10px',
              background: 'color-mix(in srgb, var(--vscode-charts-green) 10%, transparent)',
              border: '1px solid var(--vscode-charts-green)',
              borderRadius: 3, fontSize: 11, ...mono,
              color: 'var(--vscode-foreground)',
            }}>
              ✓ Within budget · limit {budgetG}g
            </div>
          )
        )}
        {/* Budget setter row */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="number"
            step="0.0001"
            min="0"
            value={budgetInput}
            onChange={e => setBudgetInput(e.target.value)}
            placeholder="Set budget (g CO₂)"
            className="eco-number-input"
            style={{
              flex: 1,
              background: 'var(--vscode-input-background)',
              color: 'var(--vscode-input-foreground)',
              border: '1px solid var(--vscode-input-border)',
              borderRadius: 2, padding: '4px 6px',
              fontSize: 11, ...mono, outline: 'none',
            }}
          />
          <button
            onClick={saveBudget}
            style={{
              padding: '4px 10px',
              background: 'var(--vscode-button-background)',
              color: 'var(--vscode-button-foreground)',
              border: 'none', borderRadius: 2,
              cursor: 'pointer', fontSize: 10, fontWeight: 600, whiteSpace: 'nowrap',
            }}
          >
            Save
          </button>
          {budgetSaved && (
            <span style={{ fontSize: 10, color: 'var(--vscode-charts-green)', whiteSpace: 'nowrap' }}>✓ Saved</span>
          )}
        </div>
      </Section>

      {/* ── SECTION 7: AUDIT HISTORY ────────────────────────────── */}
      <Section id="history" title="Audit History">
        {historyData.length === 0 ? (
          <div style={{ fontSize: 10, ...muted, fontStyle: 'italic', padding: '4px 0' }}>
            No audit history yet for this file
          </div>
        ) : (
          <>
            <div style={{ height: 80 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={historyData} margin={{ top: 4, right: 16, left: 4, bottom: 4 }}>
                  <XAxis dataKey="timestamp" hide />
                  <YAxis hide />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(v: unknown) => [`${(v as number).toFixed(6)}g`, 'Carbon'] as [string, string]}
                    labelFormatter={() => ''}
                  />
                  <Line
                    type="monotone"
                    dataKey="carbon_g"
                    stroke="var(--vscode-charts-green)"
                    strokeWidth={1.5}
                    dot={{ r: 2, fill: 'var(--vscode-charts-green)', strokeWidth: 0 }}
                    isAnimationActive={false}
                  />
                  {budgetG != null && (
                    <ReferenceLine
                      y={budgetG}
                      stroke="var(--vscode-charts-red)"
                      strokeDasharray="4 3"
                      label={{ value: 'budget', fontSize: 8, fill: 'var(--vscode-charts-red)', position: 'right' }}
                    />
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
            {/* Stats row */}
            <div style={{ display: 'flex', justifyContent: 'space-around', fontSize: 9, ...muted, ...mono, marginTop: 6 }}>
              <span>Avg: <span style={{ color: 'var(--vscode-charts-blue)' }}>{formatCarbon(histAvg)}g</span></span>
              <span>Best: <span style={{ color: 'var(--vscode-charts-blue)' }}>{formatCarbon(histBest)}g</span></span>
              <span>Worst: <span style={{ color: 'var(--vscode-charts-blue)' }}>{formatCarbon(histWorst)}g</span></span>
            </div>
          </>
        )}
      </Section>

      {/* ── SECTION 8: SANDBOX CONFIGURATION ───────────────────── */}
      <Section id="sandbox" title="Sandbox Configuration">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
              <span style={{ fontSize: 10, ...muted }}>vCPU</span>
              <span style={{ fontSize: 10, fontWeight: 600, ...mono }}>{vCpu.toFixed(1)}</span>
            </div>
            <input
              type="range" min="0.1" max="4.0" step="0.1" value={vCpu}
              onChange={e => setVCpu(parseFloat(e.target.value))}
              style={{ width: '100%', accentColor: 'var(--vscode-button-background)' }}
            />
          </div>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
              <span style={{ fontSize: 10, ...muted }}>Memory</span>
              <span style={{ fontSize: 10, fontWeight: 600, ...mono }}>{memory} MB</span>
            </div>
            <input
              type="range" min="128" max="2048" step="128" value={memory}
              onChange={e => setMemory(parseInt(e.target.value))}
              style={{ width: '100%', accentColor: 'var(--vscode-button-background)' }}
            />
          </div>
        </div>
      </Section>

      {/* ── Global styles (animations, hover, pseudo-classes) ───── */}
      <style>{`
        /* Section header hover */
        .eco-section-hdr:hover {
          background: color-mix(in srgb, var(--vscode-foreground) 5%, transparent);
        }
        /* Run button hover */
        .eco-run-btn:hover:not(:disabled) {
          background: var(--vscode-button-hoverBackground) !important;
        }
        /* Icon button hover */
        .eco-icon-btn:hover:not(:disabled) {
          opacity: 1 !important;
          background: color-mix(in srgb, var(--vscode-foreground) 8%, transparent) !important;
        }
        /* Grid dot pulse */
        @keyframes eco-pulse {
          0%, 100% { opacity: 1; transform: scale(1); }
          50%       { opacity: 0.45; transform: scale(1.7); }
        }
        .eco-grid-dot {
          width: 6px; height: 6px; border-radius: 50%;
          background: var(--vscode-charts-green);
          display: inline-block; flex-shrink: 0;
          animation: eco-pulse 1.8s ease-in-out infinite;
        }
        /* Skeleton shimmer */
        @keyframes eco-shimmer {
          0%   { background-position: -200% 0; }
          100% { background-position:  200% 0; }
        }
        .eco-shimmer {
          background: linear-gradient(
            90deg,
            var(--vscode-editor-background) 25%,
            color-mix(in srgb, var(--vscode-foreground) 6%, var(--vscode-editor-background)) 50%,
            var(--vscode-editor-background) 75%
          );
          background-size: 200% 100%;
          animation: eco-shimmer 1.4s infinite linear;
        }
        /* Spinning loader */
        @keyframes eco-spin {
          100% { transform: rotate(360deg); }
        }
        .eco-spin { display: inline-block; animation: eco-spin 0.9s linear infinite; }
        /* Animated ellipsis */
        @keyframes eco-dots {
          0%  { content: '.';   }
          33% { content: '..';  }
          66% { content: '...'; }
        }
        .eco-dots::after { content: '.'; animation: eco-dots 1.2s steps(1) infinite; }
        /* Progress bar sweep */
        @keyframes eco-sweep {
          0%   { left: -30%; }
          100% { left: 100%; }
        }
        .eco-progress { animation: eco-sweep 1.8s infinite linear; }
        /* Number input focus ring */
        .eco-number-input:focus {
          border-color: var(--vscode-button-background) !important;
          box-shadow: 0 0 0 1px var(--vscode-button-background);
        }
        /* Range track & thumb */
        input[type="range"] {
          -webkit-appearance: none; appearance: none;
          width: 100%; background: transparent; cursor: pointer;
        }
        input[type="range"]::-webkit-slider-runnable-track {
          height: 3px;
          background: var(--vscode-textSeparator-foreground);
          border-radius: 2px; border: none;
        }
        input[type="range"]::-webkit-slider-thumb {
          -webkit-appearance: none; appearance: none;
          width: 12px; height: 12px; border-radius: 50%;
          background: var(--vscode-button-background);
          margin-top: -4.5px; transition: transform 0.1s;
        }
        input[type="range"]:active::-webkit-slider-thumb { transform: scale(1.25); }
        /* Scrollbar */
        ::-webkit-scrollbar { width: 6px; }
        ::-webkit-scrollbar-track { background: transparent; }
        ::-webkit-scrollbar-thumb {
          background: var(--vscode-scrollbarSlider-background);
          border-radius: 3px;
        }
        ::-webkit-scrollbar-thumb:hover {
          background: var(--vscode-scrollbarSlider-hoverBackground);
        }
      `}</style>
    </div>
  );
}

export default App;
