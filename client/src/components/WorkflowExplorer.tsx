import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, GitBranch, Play, RefreshCw, XCircle } from 'lucide-react';
import { API_BASE } from '../api';

type WorkflowSummary = { id: string; name: string; status: string; createdAt: string };
type Workflow = WorkflowSummary & { tasks: Array<{ id: string; name: string; type: string; status: string; attempts: number; maxAttempts: number; lastError?: string; dependsOn: string[]; input: unknown; output?: unknown }> };

const sampleTasks = [
  { id: 'prepare', name: 'Prepare order', type: 'sleep', input: { seconds: 1 }, dependsOn: [], maxAttempts: 3 },
  { id: 'inventory', name: 'Check inventory', type: 'echo', input: { sku: 'DEMO-1', available: true }, dependsOn: [], maxAttempts: 3 },
  { id: 'ship', name: 'Ship order', type: 'echo', input: { action: 'ship' }, dependsOn: ['prepare', 'inventory'], maxAttempts: 3 },
];

export const WorkflowExplorer: React.FC<{ token: string; projectId: string; userRole: string }> = ({ token, projectId, userRole }) => {
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [selected, setSelected] = useState<Workflow | null>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [name, setName] = useState('Order processing demo');
  const [tasksText, setTasksText] = useState(JSON.stringify(sampleTasks, null, 2));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canEdit = userRole === 'ADMIN';
  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const refresh = useCallback(async () => {
    if (!projectId) return;
    try {
      const response = await fetch(`${API_BASE}/api/workflows?projectId=${encodeURIComponent(projectId)}`, { headers });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load workflows');
      setWorkflows(data);
      if (selected) {
        const detail = await fetch(`${API_BASE}/api/workflows/${selected.id}`, { headers });
        if (detail.ok) setSelected(await detail.json());
        const history = await fetch(`${API_BASE}/api/workflows/${selected.id}/events`, { headers });
        if (history.ok) setEvents(await history.json());
      }
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Workflow engine is unavailable. Start it with Docker Compose.'); }
  }, [headers, projectId, selected]);

  useEffect(() => { setSelected(null); setEvents([]); refresh(); }, [projectId]);
  useEffect(() => { const timer = window.setInterval(refresh, 3000); return () => window.clearInterval(timer); }, [refresh]);

  const inspect = async (id: string) => {
    try {
      const [detail, history] = await Promise.all([
        fetch(`${API_BASE}/api/workflows/${id}`, { headers }),
        fetch(`${API_BASE}/api/workflows/${id}/events`, { headers }),
      ]);
      const data = await detail.json(); if (!detail.ok) throw new Error(data.error || 'Could not load workflow');
      setSelected(data); setEvents(history.ok ? await history.json() : []); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load workflow'); }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const tasks = JSON.parse(tasksText);
      if (!Array.isArray(tasks)) throw new Error('Tasks must be a JSON array');
      const response = await fetch(`${API_BASE}/api/workflows`, {
        method: 'POST', headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ projectId, name, tasks }),
      });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Submission failed');
      await refresh(); await inspect(data.id);
    } catch (e) { setError(e instanceof Error ? e.message : 'Invalid workflow definition'); }
    finally { setBusy(false); }
  };

  const cancel = async () => {
    if (!selected) return;
    const response = await fetch(`${API_BASE}/api/workflows/${selected.id}/cancel`, { method: 'POST', headers });
    const result = await response.json(); if (!response.ok) setError(result.error || 'Cancellation failed'); else await refresh();
  };

  return <section style={styles.wrap}>
    <header style={styles.heading}><div><h1 style={styles.title}>Workflow Orchestrator</h1><p style={styles.subtitle}>Submit dependency graphs and inspect worker execution history.</p></div><button onClick={refresh} style={styles.refresh}><RefreshCw size={15}/> Refresh</button></header>
    {error && <div role="alert" style={styles.error}>{error}</div>}
    <div style={styles.columns}>
      <form onSubmit={submit} style={styles.card}>
        <h2 style={styles.sectionTitle}><GitBranch size={17}/> Submit a DAG</h2>
        <label style={styles.label}>Workflow name<input className="focus:outline-none focus:ring-2 focus:ring-cyan-500" value={name} onChange={e => setName(e.target.value)} required style={styles.input}/></label>
        <label style={styles.label}>Tasks (JSON)<textarea className="focus:outline-none focus:ring-2 focus:ring-cyan-500" value={tasksText} onChange={e => setTasksText(e.target.value)} rows={15} spellCheck={false} style={styles.textarea}/></label>
        <p style={styles.help}>Task types available: <code>echo</code>, <code>sleep</code>, <code>http_get</code>. A task runs after every <code>dependsOn</code> task completes.</p>
        <button className="transition-colors hover:bg-cyan-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-400" disabled={!canEdit || busy} style={{...styles.submit, opacity: !canEdit || busy ? 0.6 : 1}}><Play size={15}/>{busy ? 'Submitting…' : canEdit ? 'Submit workflow' : 'View only'}</button>
      </form>
      <div style={styles.card}>
        <h2 style={styles.sectionTitle}><Activity size={17}/> Workflows</h2>
        {workflows.length === 0 ? <p style={styles.help}>No workflows submitted for this project yet.</p> : workflows.map(w => <button key={w.id} onClick={() => inspect(w.id)} style={{...styles.row, ...(selected?.id === w.id ? styles.selected : {})}}><span><strong>{w.name}</strong><small>{new Date(w.createdAt).toLocaleString()}</small></span><span style={styles.badge}>{w.status}</span></button>)}
        {selected && <div style={styles.detail}>
          <div style={styles.detailHeading}><h3>{selected.name}</h3>{canEdit && ['PENDING','RUNNING'].includes(selected.status) && <button onClick={cancel} title="Cancel workflow" style={styles.cancel}><XCircle size={16}/></button>}</div>
          <div style={styles.taskList}>{selected.tasks?.map(task => <article key={task.id} style={styles.task}><div style={styles.taskHead}><strong>{task.name}</strong><span style={styles.badge}>{task.status}</span></div><small>{task.type} · attempts {task.attempts}/{task.maxAttempts}</small>{task.dependsOn?.length > 0 && <small style={styles.dependency}>Depends on: {task.dependsOn.map(id => selected.tasks.find(parent => parent.id === id)?.name || id).join(', ')}</small>}{task.lastError && <pre style={styles.errorText}>{task.lastError}</pre>}</article>)}</div>
          <h3 style={styles.historyTitle}>Execution history</h3><div style={styles.events}>{events.map(e => <div key={e.id} style={styles.event}><span>{e.type}</span><small>{new Date(e.createdAt).toLocaleTimeString()}</small></div>)}</div>
        </div>}
      </div>
    </div>
  </section>;
};

const styles: Record<string, React.CSSProperties> = {
  wrap:{color:'#e5e7eb'}, heading:{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:24}, title:{margin:'0 0 6px',fontSize:26}, subtitle:{margin:0,color:'#9ca3af'}, columns:{display:'grid',gridTemplateColumns:'minmax(350px,0.9fr) minmax(420px,1.1fr)',gap:18,alignItems:'start'}, card:{padding:22,border:'1px solid rgba(255,255,255,.08)',borderRadius:12,background:'rgba(255,255,255,.025)'}, sectionTitle:{display:'flex',alignItems:'center',gap:8,margin:'0 0 18px',fontSize:17}, label:{display:'block',fontSize:13,color:'#9ca3af',marginBottom:14}, input:{display:'block',boxSizing:'border-box',width:'100%',marginTop:7,padding:10,borderRadius:7,border:'1px solid #374151',background:'#111827',color:'#f3f4f6'}, textarea:{display:'block',boxSizing:'border-box',width:'100%',marginTop:7,padding:11,borderRadius:7,border:'1px solid #374151',background:'#0b1220',color:'#d1fae5',fontFamily:'monospace',fontSize:12}, help:{color:'#9ca3af',fontSize:12,lineHeight:1.6}, submit:{display:'inline-flex',alignItems:'center',gap:8,padding:'10px 14px',border:0,borderRadius:7,background:'#0891b2',color:'white',fontWeight:700,cursor:'pointer'}, refresh:{display:'inline-flex',alignItems:'center',gap:6,padding:'8px 12px',border:'1px solid #374151',borderRadius:7,background:'#111827',color:'#d1d5db',cursor:'pointer'}, error:{padding:12,marginBottom:16,borderRadius:8,background:'rgba(127,29,29,.35)',color:'#fecaca'}, row:{width:'100%',display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,padding:'12px 10px',border:'0',borderBottom:'1px solid rgba(255,255,255,.08)',background:'transparent',color:'#e5e7eb',textAlign:'left',cursor:'pointer'}, selected:{background:'rgba(8,145,178,.12)'}, badge:{fontSize:10,fontWeight:700,color:'#67e8f9',background:'rgba(8,145,178,.16)',padding:'4px 7px',borderRadius:20,whiteSpace:'nowrap'}, detail:{borderTop:'1px solid rgba(255,255,255,.12)',marginTop:15,paddingTop:12}, detailHeading:{display:'flex',justifyContent:'space-between',alignItems:'center'}, taskList:{display:'grid',gap:8}, task:{padding:10,borderRadius:7,background:'rgba(255,255,255,.04)'}, taskHead:{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8}, dependency:{display:'block',marginTop:4,color:'#a5b4fc'}, cancel:{border:0,background:'transparent',color:'#fca5a5',cursor:'pointer'}, errorText:{whiteSpace:'pre-wrap',color:'#fca5a5',fontSize:11}, historyTitle:{fontSize:13,margin:'15px 0 7px'}, events:{maxHeight:160,overflow:'auto'}, event:{display:'flex',justifyContent:'space-between',padding:'5px 0',fontSize:11,borderBottom:'1px solid rgba(255,255,255,.05)'}
};
