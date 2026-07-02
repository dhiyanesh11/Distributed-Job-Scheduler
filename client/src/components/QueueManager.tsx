import React, { useEffect, useState } from 'react';
import { Plus, Play, Pause, Settings, RefreshCw, AlertTriangle } from 'lucide-react';

interface QueueManagerProps {
  token: string;
  projectId: string;
  userRole: string;
}

export const QueueManager: React.FC<QueueManagerProps> = ({ token, projectId, userRole }) => {
  const isAdmin = userRole === 'ADMIN';
  const [queues, setQueues] = useState<any[]>([]);
  const [policies, setPolicies] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  // New Queue Form State
  const [showQueueForm, setShowQueueForm] = useState(false);
  const [newQueueName, setNewQueueName] = useState('');
  const [newQueuePriority, setNewQueuePriority] = useState('2');
  const [newQueueConcurrency, setNewQueueConcurrency] = useState('5');
  const [newQueuePolicy, setNewQueuePolicy] = useState('');

  // New Policy Form State
  const [showPolicyForm, setShowPolicyForm] = useState(false);
  const [policyName, setPolicyName] = useState('');
  const [policyStrategy, setPolicyStrategy] = useState('FIXED');
  const [policyDelay, setPolicyDelay] = useState('5');
  const [policyRetries, setPolicyRetries] = useState('3');

  // Editing state
  const [editingQueue, setEditingQueue] = useState<any | null>(null);
  const [editConcurrency, setEditConcurrency] = useState('5');
  const [editPriority, setEditPriority] = useState('1');
  const [editPolicy, setEditPolicy] = useState('');

  const fetchData = async () => {
    try {
      // 1. Fetch queues
      const queueRes = await fetch(`http://localhost:5000/api/queues?projectId=${projectId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!queueRes.ok) throw new Error('Failed to load queues');
      const queueData = await queueRes.json();
      setQueues(queueData);

      // 2. Fetch retry policies
      const policyRes = await fetch(`http://localhost:5000/api/queues/policies`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!policyRes.ok) throw new Error('Failed to load policies');
      const policyData = await policyRes.json();
      setPolicies(policyData);

      if (policyData.length > 0 && !newQueuePolicy) {
        setNewQueuePolicy(policyData[0].id);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [projectId]);

  const handleToggleStatus = async (queueId: string, currentStatus: string) => {
    setActionLoading(queueId);
    const targetStatus = currentStatus === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    try {
      const res = await fetch(`http://localhost:5000/api/queues/${queueId}/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: targetStatus }),
      });
      if (!res.ok) throw new Error('Failed to toggle queue status');
      await fetchData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setActionLoading(null);
    }
  };

  const handleCreateQueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newQueueName) return;
    setError('');

    try {
      const res = await fetch(`http://localhost:5000/api/queues`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: newQueueName,
          priority: newQueuePriority,
          concurrencyLimit: newQueueConcurrency,
          projectId,
          retryPolicyId: newQueuePolicy || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create queue');

      setNewQueueName('');
      setShowQueueForm(false);
      await fetchData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policyName) return;
    setError('');

    try {
      const res = await fetch(`http://localhost:5000/api/queues/policies`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: policyName,
          strategy: policyStrategy,
          delaySeconds: policyDelay,
          maxRetries: policyRetries,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create policy');

      setPolicyName('');
      setShowPolicyForm(false);
      await fetchData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleUpdateQueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingQueue) return;
    setError('');

    try {
      const res = await fetch(`http://localhost:5000/api/queues/${editingQueue.id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          priority: editPriority,
          concurrencyLimit: editConcurrency,
          retryPolicyId: editPolicy || null,
        }),
      });
      if (!res.ok) throw new Error('Failed to update queue');

      setEditingQueue(null);
      await fetchData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const getPriorityLabel = (priority: number) => {
    if (priority >= 3) return { label: 'High', style: { background: 'rgba(239,68,68,0.1)', color: '#f87171', border: '1px solid rgba(239,68,68,0.2)' } };
    if (priority === 2) return { label: 'Medium', style: { background: 'rgba(245,158,11,0.1)', color: '#fbbf24', border: '1px solid rgba(245,158,11,0.2)' } };
    return { label: 'Low', style: { background: 'rgba(59,130,246,0.1)', color: '#60a5fa', border: '1px solid rgba(59,130,246,0.2)' } };
  };

  if (loading) {
    return (
      <div style={styles.center}>
        <RefreshCw className="spinning" size={32} color="#00f2fe" />
      </div>
    );
  }

  return (
    <div style={styles.container}>
      {error && (
        <div style={styles.errorBanner}>
          <AlertTriangle size={18} />
          <span>{error}</span>
        </div>
      )}

      <div style={styles.header}>
        <h1 style={styles.title}>Queue Configurations</h1>
        {isAdmin ? (
          <div style={styles.actions}>
            <button className="btn btn-secondary" onClick={() => setShowPolicyForm(true)}>
              New Retry Policy
            </button>
            <button className="btn btn-primary" onClick={() => setShowQueueForm(true)}>
              <Plus size={16} /> Create Queue
            </button>
          </div>
        ) : (
          <span style={{ fontSize: '0.85rem', color: '#9ca3af', padding: '6px 12px', background: 'rgba(255,255,255,0.05)', borderRadius: 15 }}>
            🔒 Read-only access
          </span>
        )}
      </div>

      <div style={styles.mainGrid}>
        {/* Queues List */}
        <div style={styles.queuesColumn}>
          {queues.length === 0 ? (
            <div className="glass-panel" style={styles.emptyCard}>
              <p>No job queues created in this project. Click "Create Queue" to configure one.</p>
            </div>
          ) : (
            <div style={styles.queuesList}>
              {queues.map((queue) => {
                const priorityInfo = getPriorityLabel(queue.priority);
                const stats = queue.stats || {};
                const activeJobs = (stats.RUNNING || 0) + (stats.CLAIMED || 0);

                return (
                  <div key={queue.id} className="glass-panel" style={styles.queueCard}>
                    <div style={styles.cardHeader}>
                      <div>
                        <h3 style={styles.queueName}>{queue.name}</h3>
                        <span style={styles.policyTag}>
                          Retry Policy: {queue.retryPolicy ? `${queue.retryPolicy.name} (${queue.retryPolicy.strategy})` : 'None'}
                        </span>
                      </div>
                      <div style={styles.headerBadges}>
                        <span style={{ ...styles.priorityBadge, ...priorityInfo.style }}>
                          {priorityInfo.label}
                        </span>
                        <span className={`badge ${queue.status === 'ACTIVE' ? 'badge-active' : 'badge-inactive'}`}>
                          {queue.status}
                        </span>
                      </div>
                    </div>

                    <div style={styles.statsRow}>
                      <div style={styles.statBox}>
                        <span style={styles.statLabel}>Queued</span>
                        <span style={styles.statVal}>{stats.QUEUED || 0}</span>
                      </div>
                      <div style={styles.statBox}>
                        <span style={styles.statLabel}>Processing</span>
                        <span style={styles.statVal}>{activeJobs}</span>
                      </div>
                      <div style={styles.statBox}>
                        <span style={styles.statLabel}>Success</span>
                        <span style={{ ...styles.statVal, color: '#10b981' }}>{stats.COMPLETED || 0}</span>
                      </div>
                      <div style={styles.statBox}>
                        <span style={styles.statLabel}>Failed (DLQ)</span>
                        <span style={{ ...styles.statVal, color: '#ef4444' }}>{stats.FAILED || 0}</span>
                      </div>
                    </div>

                    <div style={styles.cardFooter}>
                      <div style={styles.limitInfo}>
                        <span>Concurrency Limit:</span>
                        <strong>{queue.concurrencyLimit} concurrent workers</strong>
                      </div>
                      {isAdmin && (
                        <div style={styles.cardButtons}>
                          <button
                            className="btn btn-secondary btn-icon"
                            onClick={() => {
                              setEditingQueue(queue);
                              setEditConcurrency(queue.concurrencyLimit.toString());
                              setEditPriority(queue.priority.toString());
                              setEditPolicy(queue.retryPolicyId || '');
                            }}
                          >
                            <Settings size={16} />
                          </button>
                          <button
                            className={`btn btn-icon ${queue.status === 'ACTIVE' ? 'btn-danger' : 'btn-primary'}`}
                            style={{ padding: 8 }}
                            onClick={() => handleToggleStatus(queue.id, queue.status)}
                            disabled={actionLoading === queue.id}
                          >
                            {queue.status === 'ACTIVE' ? <Pause size={16} /> : <Play size={16} />}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Policies sidebar view */}
        <div style={styles.policyColumn}>
          <div className="glass-panel" style={styles.policyPanel}>
            <h3 style={styles.panelHeaderTitle}>Retry Strategies</h3>
            <div style={styles.policyList}>
              {policies.map((p) => (
                <div key={p.id} style={styles.policyItem}>
                  <div style={styles.policyMeta}>
                    <strong style={styles.policyNameText}>{p.name}</strong>
                    <span style={styles.policyDetails}>
                      Strategy: {p.strategy} | Backoff: {p.delaySeconds}s | Limit: {p.maxRetries}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* CREATE QUEUE MODAL */}
      {showQueueForm && (
        <div style={styles.modalOverlay}>
          <div className="glass-panel" style={styles.modalCard}>
            <h2 style={styles.modalTitle}>Configure Job Queue</h2>
            <form onSubmit={handleCreateQueue}>
              <div className="form-group">
                <label>Queue Identifier (Name)</label>
                <input
                  type="text"
                  className="form-control"
                  placeholder="e.g. email-delivery, video-encode"
                  value={newQueueName}
                  onChange={(e) => setNewQueueName(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Queue Priority Level</label>
                <select
                  className="form-control"
                  value={newQueuePriority}
                  onChange={(e) => setNewQueuePriority(e.target.value)}
                >
                  <option value="3">High Priority</option>
                  <option value="2">Medium Priority</option>
                  <option value="1">Low Priority</option>
                </select>
              </div>

              <div className="form-group">
                <label>Max Concurrency Limit</label>
                <input
                  type="number"
                  className="form-control"
                  min="1"
                  max="100"
                  value={newQueueConcurrency}
                  onChange={(e) => setNewQueueConcurrency(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Assign Retry Policy</label>
                <select
                  className="form-control"
                  value={newQueuePolicy}
                  onChange={(e) => setNewQueuePolicy(e.target.value)}
                >
                  <option value="">No retry policy (Fail immediately)</option>
                  {policies.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.strategy})</option>
                  ))}
                </select>
              </div>

              <div style={styles.modalButtons}>
                <button type="button" className="btn btn-secondary" onClick={() => setShowQueueForm(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Deploy Queue
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE RETRY POLICY MODAL */}
      {showPolicyForm && (
        <div style={styles.modalOverlay}>
          <div className="glass-panel" style={styles.modalCard}>
            <h2 style={styles.modalTitle}>New Retry Policy</h2>
            <form onSubmit={handleCreatePolicy}>
              <div className="form-group">
                <label>Policy Name</label>
                <input
                  type="text"
                  className="form-control"
                  placeholder="e.g. Exponential-3-Retries"
                  value={policyName}
                  onChange={(e) => setPolicyName(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Backoff Algorithm</label>
                <select
                  className="form-control"
                  value={policyStrategy}
                  onChange={(e) => setPolicyStrategy(e.target.value)}
                >
                  <option value="FIXED">Fixed Interval</option>
                  <option value="LINEAR">Linear Backoff</option>
                  <option value="EXPONENTIAL">Exponential Backoff</option>
                </select>
              </div>

              <div className="form-group">
                <label>Delay Factor (Seconds)</label>
                <input
                  type="number"
                  className="form-control"
                  min="1"
                  value={policyDelay}
                  onChange={(e) => setPolicyDelay(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Maximum Attempts</label>
                <input
                  type="number"
                  className="form-control"
                  min="1"
                  max="10"
                  value={policyRetries}
                  onChange={(e) => setPolicyRetries(e.target.value)}
                  required
                />
              </div>

              <div style={styles.modalButtons}>
                <button type="button" className="btn btn-secondary" onClick={() => setShowPolicyForm(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Policy
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT QUEUE MODAL */}
      {editingQueue && (
        <div style={styles.modalOverlay}>
          <div className="glass-panel" style={styles.modalCard}>
            <h2 style={styles.modalTitle}>Edit Queue: {editingQueue.name}</h2>
            <form onSubmit={handleUpdateQueue}>
              <div className="form-group">
                <label>Priority Weight</label>
                <select
                  className="form-control"
                  value={editPriority}
                  onChange={(e) => setEditPriority(e.target.value)}
                >
                  <option value="3">High Priority</option>
                  <option value="2">Medium Priority</option>
                  <option value="1">Low Priority</option>
                </select>
              </div>

              <div className="form-group">
                <label>Concurrency Limit</label>
                <input
                  type="number"
                  className="form-control"
                  min="1"
                  max="100"
                  value={editConcurrency}
                  onChange={(e) => setEditConcurrency(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label>Retry Policy</label>
                <select
                  className="form-control"
                  value={editPolicy}
                  onChange={(e) => setEditPolicy(e.target.value)}
                >
                  <option value="">None (Fail immediately)</option>
                  {policies.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.strategy})</option>
                  ))}
                </select>
              </div>

              <div style={styles.modalButtons}>
                <button type="button" className="btn btn-secondary" onClick={() => setEditingQueue(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

const styles = {
  container: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '24px',
  },
  center: {
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    height: '200px',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap' as const,
    gap: '16px',
  },
  title: {
    fontSize: '1.5rem',
    color: '#f3f4f6',
  },
  actions: {
    display: 'flex',
    gap: '12px',
  },
  mainGrid: {
    display: 'flex',
    flexWrap: 'wrap' as const,
    gap: '24px',
  },
  queuesColumn: {
    flex: '2 1 600px',
  },
  policyColumn: {
    flex: '1 1 300px',
  },
  queuesList: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '20px',
  },
  queueCard: {
    padding: '24px',
  },
  cardHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: '16px',
    borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
    paddingBottom: '12px',
  },
  queueName: {
    fontSize: '1.25rem',
    color: '#f3f4f6',
  },
  policyTag: {
    fontSize: '0.8rem',
    color: '#9ca3af',
  },
  headerBadges: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  priorityBadge: {
    padding: '4px 8px',
    borderRadius: '6px',
    fontSize: '0.75rem',
    fontWeight: 'bold',
  },
  statsRow: {
    display: 'flex',
    gap: '16px',
    margin: '20px 0',
    flexWrap: 'wrap' as const,
  },
  statBox: {
    flex: 1,
    minWidth: '100px',
    background: 'rgba(255, 255, 255, 0.02)',
    border: '1px solid rgba(255, 255, 255, 0.04)',
    borderRadius: '8px',
    padding: '12px',
    textAlign: 'center' as const,
  },
  statLabel: {
    fontSize: '0.75rem',
    color: '#6b7280',
    textTransform: 'uppercase',
    display: 'block',
    marginBottom: '4px',
  },
  statVal: {
    fontSize: '1.25rem',
    fontWeight: 'bold',
    color: '#e5e7eb',
  },
  cardFooter: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTop: '1px solid rgba(255, 255, 255, 0.05)',
    paddingTop: '16px',
  },
  limitInfo: {
    fontSize: '0.85rem',
    color: '#9ca3af',
  },
  cardButtons: {
    display: 'flex',
    gap: '8px',
  },
  policyPanel: {
    padding: '24px',
  },
  panelHeaderTitle: {
    fontSize: '1.1rem',
    color: '#f3f4f6',
    marginBottom: '16px',
    borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
    paddingBottom: '10px',
  },
  policyList: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '12px',
  },
  policyItem: {
    padding: '12px',
    background: 'rgba(255, 255, 255, 0.02)',
    border: '1px solid rgba(255, 255, 255, 0.04)',
    borderRadius: '8px',
  },
  policyMeta: {
    display: 'flex',
    flexDirection: 'column' as const,
  },
  policyNameText: {
    fontSize: '0.9rem',
    color: '#e5e7eb',
  },
  policyDetails: {
    fontSize: '0.75rem',
    color: '#6b7280',
    marginTop: '4px',
  },
  errorBanner: {
    background: 'rgba(239, 68, 68, 0.1)',
    border: '1px solid rgba(239, 68, 68, 0.2)',
    color: '#f87171',
    padding: '12px 20px',
    borderRadius: '8px',
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    fontSize: '0.9rem',
  },
  emptyCard: {
    padding: '40px',
    textAlign: 'center' as const,
    color: '#9ca3af',
  },
  modalOverlay: {
    position: 'fixed' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0, 0, 0, 0.6)',
    backdropFilter: 'blur(4px)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
    padding: '20px',
  },
  modalCard: {
    width: '100%',
    maxWidth: '460px',
    padding: '30px',
    border: '1px solid rgba(255,255,255,0.1)',
  },
  modalTitle: {
    fontSize: '1.3rem',
    color: '#f3f4f6',
    marginBottom: '20px',
  },
  modalButtons: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: '12px',
    marginTop: '24px',
  },
};
