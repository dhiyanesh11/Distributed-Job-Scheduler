import React, { useEffect, useState } from 'react';
import { Activity, Users, CheckCircle, Clock, Server, Terminal, ArrowRight } from 'lucide-react';

interface DashboardProps {
  token: string;
  projectId: string;
  userRole: string;
  onNavigateToJobs: () => void;
}

export const Dashboard: React.FC<DashboardProps> = ({ token, projectId, userRole, onNavigateToJobs }) => {
  const [stats, setStats] = useState<any>(null);
  const [workers, setWorkers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchData = async () => {
    try {
      // 1. Fetch dashboard metrics
      const statsRes = await fetch(`http://localhost:5000/api/dashboard/stats?projectId=${projectId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!statsRes.ok) throw new Error('Failed to load statistics');
      const statsData = await statsRes.json();
      setStats(statsData);

      // 2. Fetch workers list
      const workersRes = await fetch(`http://localhost:5000/api/dashboard/workers`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!workersRes.ok) throw new Error('Failed to load workers');
      const workersData = await workersRes.json();
      setWorkers(workersData);
      
      setError('');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();

    // Connect to Server-Sent Events stream for real-time updates
    const eventSource = new EventSource(`http://localhost:5000/api/dashboard/stream?projectId=${projectId}&token=${token}`);

    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'refresh') {
          fetchData();
        }
      } catch (err) {
        console.error('SSE message error:', err);
      }
    };

    eventSource.onerror = (err) => {
      console.error('SSE Connection error:', err);
    };

    return () => {
      eventSource.close();
    };
  }, [projectId, token]);

  if (loading && !stats) {
    return (
      <div style={styles.loadingContainer}>
        <Activity className="spinning" size={40} color="#00f2fe" />
        <p style={{ marginTop: 15, color: '#9ca3af' }}>Gathering execution metrics...</p>
      </div>
    );
  }

  const { statusCounts = {}, metrics = {}, timeline = [], recentLogs = [], activeWorkersCount = 0 } = stats || {};

  // Custom SVG Chart builder
  const renderSvgChart = () => {
    if (!timeline || timeline.length === 0) return null;

    const width = 500;
    const height = 150;
    const padding = 20;

    const maxVal = Math.max(...timeline.map((d: any) => d.success + d.failed), 5);

    const points = timeline.map((d: any, index: number) => {
      const x = padding + (index * (width - 2 * padding)) / (timeline.length - 1);
      const y = height - padding - ((d.success + d.failed) / maxVal) * (height - 2 * padding);
      return { x, y, data: d };
    });

    const pathData = points.map((p: any, i: number) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

    return (
      <div style={styles.chartWrapper}>
        <div style={styles.chartHeader}>
          <h3>Job Throughput (Past 30 Mins)</h3>
          <span style={styles.chartLegend}>
            <span style={{ ...styles.legendDot, background: '#00f2fe' }}></span> Total Runs
          </span>
        </div>
        <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} style={styles.svg}>
          {/* Grid lines */}
          <line x1={padding} y1={height / 2} x2={width - padding} y2={height / 2} stroke="rgba(255,255,255,0.05)" strokeDasharray="4 4" />
          <line x1={padding} y1={height - padding} x2={width - padding} y2={height - padding} stroke="rgba(255,255,255,0.1)" />

          {/* Line path */}
          <path d={pathData} fill="none" stroke="url(#gradient-primary)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />

          {/* Glowing Area under path */}
          <path
            d={`${pathData} L ${points[points.length - 1].x} ${height - padding} L ${points[0].x} ${height - padding} Z`}
            fill="url(#gradient-area)"
            opacity="0.15"
          />

          {/* Points */}
          {points.map((p: any, i: number) => (
            <g key={i} className="chart-dot-group">
              <circle cx={p.x} cy={p.y} r="5" fill="#080b11" stroke="#00f2fe" strokeWidth="2.5" />
              <text x={p.x} y={p.y - 10} textAnchor="middle" fill="#f3f4f6" fontSize="10" fontWeight="bold">
                {p.data.success + p.data.failed}
              </text>
            </g>
          ))}

          {/* Gradients definitions */}
          <defs>
            <linearGradient id="gradient-primary" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#00f2fe" />
              <stop offset="100%" stopColor="#4facfe" />
            </linearGradient>
            <linearGradient id="gradient-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00f2fe" />
              <stop offset="100%" stopColor="#00f2fe" stopOpacity="0" />
            </linearGradient>
          </defs>
        </svg>
        <div style={styles.chartLabels}>
          {timeline.map((d: any, i: number) => (
            <span key={i} style={styles.chartXLabel}>{d.time}</span>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div>
      {error && <div style={{ color: '#ef4444', marginBottom: 20 }}>{error}</div>}

      {/* Grid count cards */}
      <div className="dashboard-grid">
        <div className="glass-panel metrics-card">
          <div className="metrics-info">
            <h3>Queued Jobs</h3>
            <p>{statusCounts.QUEUED || 0}</p>
          </div>
          <div className="metrics-icon" style={{ borderColor: 'rgba(59, 130, 246, 0.2)' }}>
            <Clock size={24} color="#3b82f6" />
          </div>
        </div>

        <div className="glass-panel metrics-card">
          <div className="metrics-info">
            <h3>Running Jobs</h3>
            <p>{statusCounts.RUNNING || 0}</p>
          </div>
          <div className="metrics-icon" style={{ borderColor: 'rgba(0, 242, 254, 0.2)' }}>
            <Activity size={24} color="#00f2fe" className={statusCounts.RUNNING > 0 ? "spinning" : ""} />
          </div>
        </div>

        <div className="glass-panel metrics-card">
          <div className="metrics-info">
            <h3>Success Rate (24h)</h3>
            <p>{metrics.successRate24h ?? 100}%</p>
          </div>
          <div className="metrics-icon" style={{ borderColor: 'rgba(16, 185, 129, 0.2)' }}>
            <CheckCircle size={24} color="#10b981" />
          </div>
        </div>

        <div className="glass-panel metrics-card">
          <div className="metrics-info">
            <h3>Active Workers</h3>
            <p>{activeWorkersCount || 0}</p>
          </div>
          <div className="metrics-icon" style={{ borderColor: 'rgba(245, 158, 11, 0.2)' }}>
            <Users size={24} color="#f59e0b" />
          </div>
        </div>
      </div>

      <div style={styles.mainGrid}>
        {/* Left Side: Performance Metrics & Workers */}
        <div style={styles.leftCol}>
          <div className="glass-panel" style={{ padding: 24, marginBottom: 24 }}>
            {renderSvgChart()}
          </div>

          <div className="glass-panel" style={{ padding: 24 }}>
            <div style={styles.panelHeader}>
              <h2 style={styles.panelTitle}><Server size={20} color="#00f2fe" /> Active Worker Nodes</h2>
            </div>
            {workers.length === 0 ? (
              <p style={styles.emptyText}>No workers registered. Start a worker node using command: <br /><code>npm run worker -- --name=Worker-1</code></p>
            ) : (
              <div style={styles.workerList}>
                {workers.map((worker) => (
                  <div key={worker.id} style={styles.workerCard}>
                    <div style={styles.workerMain}>
                      <div>
                        <span style={styles.workerName}>{worker.name}</span>
                        <span style={styles.workerHost}>{worker.hostname}</span>
                      </div>
                      <span className={`badge ${worker.status === 'ACTIVE' ? 'badge-active' : 'badge-inactive'}`}>
                        {worker.status}
                      </span>
                    </div>

                    <div style={styles.workerSpecs}>
                      <div style={styles.specItem}>
                        <span>Capacity Claims</span>
                        <span style={{ fontWeight: 'bold' }}>{worker.runningJobsCount} / {worker.concurrency}</span>
                      </div>

                      {worker.heartbeats && worker.heartbeats[0] && (
                        <>
                          <div style={styles.specItem}>
                            <span>CPU Usage</span>
                            <span style={{ fontWeight: 'bold' }}>{Math.round(worker.heartbeats[0].cpuUsage)}%</span>
                          </div>
                          <div style={styles.progressBarBg}>
                            <div style={{ ...styles.progressBarFill, width: `${Math.min(100, worker.heartbeats[0].cpuUsage)}%`, background: '#3b82f6' }}></div>
                          </div>

                          <div style={styles.specItem}>
                            <span>Memory Load</span>
                            <span style={{ fontWeight: 'bold' }}>{Math.round(worker.heartbeats[0].memoryUsage)}%</span>
                          </div>
                          <div style={styles.progressBarBg}>
                            <div style={{ ...styles.progressBarFill, width: `${Math.min(100, worker.heartbeats[0].memoryUsage)}%`, background: '#f59e0b' }}></div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Side: Live Logs Terminal */}
        <div style={styles.rightCol}>
          <div className="glass-panel" style={styles.terminalPanel}>
            <div style={styles.terminalHeader}>
              <div style={styles.terminalHeaderTitle}>
                <Terminal size={18} color="#00f2fe" />
                <span>Job Live Execution Console</span>
              </div>
              <span style={styles.liveIndicator}>
                <span style={styles.livePulse}></span> LIVE STREAM
              </span>
            </div>

            <div style={styles.terminalBody}>
              {recentLogs.length === 0 ? (
                <div style={styles.terminalEmpty}>
                  No execution logs streaming. Trigger or schedule a job to inspect live processing events.
                </div>
              ) : (
                recentLogs.map((log: any) => (
                  <div key={log.id} style={styles.terminalRow}>
                    <span style={styles.timestamp}>[{new Date(log.timestamp).toLocaleTimeString()}]</span>
                    <span style={{ ...styles.logLevel, color: log.level === 'ERROR' ? '#ef4444' : log.level === 'WARN' ? '#f59e0b' : '#3b82f6' }}>
                      {log.level}
                    </span>
                    <span style={styles.logJobId}>[{log.job.queue.name}::{log.job.id.substring(0, 8)}]</span>
                    <span style={styles.logMessage}>{log.message}</span>
                  </div>
                ))
              )}
            </div>

            <button className="btn btn-secondary" style={styles.viewJobsBtn} onClick={onNavigateToJobs}>
              Open Job Explorer <ArrowRight size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const styles = {
  loadingContainer: {
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'center',
    justifyContent: 'center',
    height: '300px',
  },
  mainGrid: {
    display: 'flex',
    flexWrap: 'wrap' as const,
    gap: '24px',
    marginTop: '10px',
  },
  leftCol: {
    flex: '1 1 500px',
    display: 'flex',
    flexDirection: 'column' as const,
  },
  rightCol: {
    flex: '1 1 400px',
    display: 'flex',
  },
  panelHeader: {
    marginBottom: '20px',
  },
  panelTitle: {
    fontSize: '1.2rem',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    color: '#f3f4f6',
  },
  emptyText: {
    color: '#9ca3af',
    fontSize: '0.9rem',
    textAlign: 'center' as const,
    padding: '30px 10px',
    lineHeight: '1.6',
  },
  workerList: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '16px',
  },
  workerCard: {
    background: 'rgba(255, 255, 255, 0.02)',
    border: '1px solid rgba(255, 255, 255, 0.04)',
    borderRadius: '10px',
    padding: '16px',
  },
  workerMain: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: '12px',
  },
  workerName: {
    fontSize: '0.95rem',
    fontWeight: 'bold',
    color: '#f3f4f6',
    display: 'block',
  },
  workerHost: {
    fontSize: '0.75rem',
    color: '#6b7280',
  },
  workerSpecs: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '6px',
  },
  specItem: {
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: '0.8rem',
    color: '#9ca3af',
  },
  progressBarBg: {
    width: '100%',
    height: '4px',
    background: 'rgba(255, 255, 255, 0.05)',
    borderRadius: '2px',
    overflow: 'hidden',
    marginBottom: '6px',
  },
  progressBarFill: {
    height: '100%',
    borderRadius: '2px',
    transition: 'width 0.5s ease',
  },
  terminalPanel: {
    flex: 1,
    padding: '24px',
    display: 'flex',
    flexDirection: 'column' as const,
    minHeight: '400px',
  },
  terminalHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '16px',
    borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
    paddingBottom: '12px',
  },
  terminalHeaderTitle: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    fontSize: '1rem',
    fontWeight: 'bold',
    color: '#f3f4f6',
  },
  liveIndicator: {
    fontSize: '0.75rem',
    color: '#00f2fe',
    fontWeight: 'bold',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  livePulse: {
    width: '8px',
    height: '8px',
    background: '#00f2fe',
    borderRadius: '50%',
    display: 'inline-block',
    boxShadow: '0 0 10px #00f2fe',
    animation: 'pulse-glow 1.5s infinite',
  },
  terminalBody: {
    flex: 1,
    background: '#040711',
    border: '1px solid rgba(255, 255, 255, 0.05)',
    borderRadius: '8px',
    padding: '16px',
    fontFamily: 'monospace',
    fontSize: '0.8rem',
    overflowY: 'auto' as const,
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '8px',
    maxHeight: '450px',
  },
  terminalEmpty: {
    color: '#4b5563',
    textAlign: 'center' as const,
    marginTop: '60px',
  },
  terminalRow: {
    lineHeight: '1.4',
    wordBreak: 'break-all' as const,
  },
  timestamp: {
    color: '#6b7280',
    marginRight: '6px',
  },
  logLevel: {
    fontWeight: 'bold' as const,
    marginRight: '6px',
  },
  logJobId: {
    color: '#8b5cf6',
    marginRight: '8px',
  },
  logMessage: {
    color: '#e5e7eb',
  },
  viewJobsBtn: {
    marginTop: '16px',
    width: '100%',
  },
  chartWrapper: {
    display: 'flex',
    flexDirection: 'column' as const,
  },
  chartHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '14px',
  },
  chartLegend: {
    fontSize: '0.8rem',
    color: '#9ca3af',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  legendDot: {
    width: '8px',
    height: '8px',
    borderRadius: '50%',
  },
  svg: {
    overflow: 'visible',
  },
  chartLabels: {
    display: 'flex',
    justifyContent: 'space-between',
    padding: '0 20px',
    marginTop: '8px',
  },
  chartXLabel: {
    fontSize: '0.75rem',
    color: '#6b7280',
  },
};
