import React, { useEffect, useState } from 'react';
import { RotateCcw, XCircle, Search, Filter, RefreshCw, Calendar, Clock, Database, Plus, Terminal } from 'lucide-react';

interface JobExplorerProps {
  token: string;
  projectId: string;
  userRole: string;
}

export const JobExplorer: React.FC<JobExplorerProps> = ({ token, projectId, userRole }) => {
  const isAdmin = userRole === 'ADMIN';
  const [jobs, setJobs] = useState<any[]>([]);
  const [queues, setQueues] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedJob, setSelectedJob] = useState<any | null>(null);
  const [selectedJobLogs, setSelectedJobLogs] = useState<any[]>([]);
  const [selectedJobExecs, setSelectedJobExecs] = useState<any[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [dependsOnJobId, setDependsOnJobId] = useState('');

  // Pagination & Filtering
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [queueFilter, setQueueFilter] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  // New Job Creation
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newJobQueue, setNewJobQueue] = useState('');
  const [newJobType, setNewJobType] = useState('IMMEDIATE');
  const [newJobPayload, setNewJobPayload] = useState('{\n  "taskName": "demo-task",\n  "duration": 2000,\n  "fail": false\n}');
  const [newJobDelay, setNewJobDelay] = useState('10');
  const [newJobRunAt, setNewJobRunAt] = useState('');
  const [newJobCron, setNewJobCron] = useState('*/1 * * * *');
  // Batch
  const [batchName, setBatchName] = useState('Batch-Run-1');
  const [batchPayloads, setBatchPayloads] = useState('[\n  {"id": 1, "duration": 1000},\n  {"id": 2, "duration": 2000, "fail": true},\n  {"id": 3, "duration": 1500}\n]');

  const fetchJobs = async () => {
    setLoading(true);
    try {
      const queryParams = new URLSearchParams({
        projectId,
        page: page.toString(),
        limit: '8',
      });
      if (statusFilter) queryParams.append('status', statusFilter);
      if (typeFilter) queryParams.append('type', typeFilter);
      if (queueFilter) queryParams.append('queueId', queueFilter);
      if (searchTerm) queryParams.append('search', searchTerm);

      const res = await fetch(`http://localhost:5000/api/jobs?${queryParams.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to load jobs');
      const data = await res.json();
      setJobs(data.jobs);
      setTotalPages(data.pagination.totalPages || 1);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const fetchQueues = async () => {
    try {
      const res = await fetch(`http://localhost:5000/api/queues?projectId=${projectId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setQueues(data);
        if (data.length > 0 && !newJobQueue) {
          setNewJobQueue(data[0].id);
        }
      }
    } catch (err) {
      console.error(err);
    }
  };

  useEffect(() => {
    fetchJobs();
    fetchQueues();
  }, [projectId, page, statusFilter, typeFilter, queueFilter]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchJobs();
  };

  const handleRowClick = async (job: any) => {
    setSelectedJob(job);
    setLogsLoading(true);
    try {
      const res = await fetch(`http://localhost:5000/api/jobs/${job.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to load job details');
      const data = await res.json();
      setSelectedJobLogs(data.logs || []);
      setSelectedJobExecs(data.executions || []);
    } catch (err: any) {
      console.error(err);
    } finally {
      setLogsLoading(false);
    }
  };

  const handleRetryJob = async (jobId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setError('');
    try {
      const res = await fetch(`http://localhost:5000/api/jobs/${jobId}/retry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to trigger retry');
      
      // refresh
      if (selectedJob && selectedJob.id === jobId) {
        await handleRowClick(selectedJob);
      }
      await fetchJobs();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCancelJob = async (jobId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setError('');
    try {
      const res = await fetch(`http://localhost:5000/api/jobs/${jobId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to cancel job');
      
      if (selectedJob && selectedJob.id === jobId) {
        await handleRowClick(selectedJob);
      }
      await fetchJobs();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreateJob = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    
    let payloadToSend: any = {};
    if (newJobType === 'BATCH') {
      try {
        payloadToSend = JSON.parse(batchPayloads);
      } catch {
        setError('Batch Payloads must be valid JSON array');
        return;
      }
    } else {
      try {
        payloadToSend = JSON.parse(newJobPayload);
      } catch {
        setError('Payload must be valid JSON object');
        return;
      }
    }

    try {
      const res = await fetch(`http://localhost:5000/api/jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          queueId: newJobQueue,
          type: newJobType,
          payload: newJobType !== 'BATCH' ? payloadToSend : undefined,
          delaySeconds: newJobType === 'DELAYED' ? newJobDelay : undefined,
          runAt: newJobType === 'SCHEDULED' ? newJobRunAt : undefined,
          cronExpression: newJobType === 'RECURRING' ? newJobCron : undefined,
          batchName: newJobType === 'BATCH' ? batchName : undefined,
          batchPayloads: newJobType === 'BATCH' ? payloadToSend : undefined,
          dependsOnJobId: dependsOnJobId || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to dispatch job');

      setShowCreateForm(false);
      setPage(1);
      fetchJobs();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const getStatusBadgeClass = (status: string) => {
    switch (status) {
      case 'QUEUED': return 'badge-queued';
      case 'SCHEDULED': return 'badge-scheduled';
      case 'RUNNING': return 'badge-running';
      case 'COMPLETED': return 'badge-completed';
      case 'FAILED': return 'badge-failed';
      case 'CANCELLED': return 'badge-cancelled';
      default: return 'badge-queued';
    }
  };

  return (
    <div style={styles.container}>
      {error && <div style={styles.errorAlert}>{error}</div>}

      <div style={styles.header}>
        <h1 style={styles.title}>Job Explorer & Controller</h1>
        {isAdmin ? (
          <button className="btn btn-primary" onClick={() => { setDependsOnJobId(''); setShowCreateForm(true); }}>
            <Plus size={16} /> Dispatch New Job
          </button>
        ) : (
          <span style={{ fontSize: '0.85rem', color: '#9ca3af', padding: '6px 12px', background: 'rgba(255,255,255,0.05)', borderRadius: 15 }}>
            🔒 Read-only access
          </span>
        )}
      </div>

      {/* Filters bar */}
      <div className="glass-panel" style={styles.filtersBar}>
        <form onSubmit={handleSearchSubmit} style={styles.searchForm}>
          <Search size={18} color="#6b7280" />
          <input
            type="text"
            className="form-control"
            style={styles.searchInput}
            placeholder="Search by Job ID or payload content..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
          <button type="submit" style={{ display: 'none' }} />
        </form>

        <div style={styles.dropdownFilters}>
          <div style={styles.filterGroup}>
            <Filter size={14} color="#9ca3af" />
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
              style={styles.filterSelect}
            >
              <option value="">All Statuses</option>
              <option value="QUEUED">QUEUED</option>
              <option value="SCHEDULED">SCHEDULED</option>
              <option value="RUNNING">RUNNING</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="FAILED">FAILED (DLQ)</option>
              <option value="CANCELLED">CANCELLED</option>
            </select>
          </div>

          <div style={styles.filterGroup}>
            <Filter size={14} color="#9ca3af" />
            <select
              value={typeFilter}
              onChange={(e) => { setTypeFilter(e.target.value); setPage(1); }}
              style={styles.filterSelect}
            >
              <option value="">All Types</option>
              <option value="IMMEDIATE">IMMEDIATE</option>
              <option value="DELAYED">DELAYED</option>
              <option value="SCHEDULED">SCHEDULED</option>
              <option value="RECURRING">RECURRING</option>
              <option value="BATCH">BATCH</option>
            </select>
          </div>

          <div style={styles.filterGroup}>
            <Database size={14} color="#9ca3af" />
            <select
              value={queueFilter}
              onChange={(e) => { setQueueFilter(e.target.value); setPage(1); }}
              style={styles.filterSelect}
            >
              <option value="">All Queues</option>
              {queues.map(q => (
                <option key={q.id} value={q.id}>{q.name}</option>
              ))}
            </select>
          </div>

          <button className="btn btn-secondary btn-icon" onClick={fetchJobs}>
            <RefreshCw size={16} />
          </button>
        </div>
      </div>

      <div style={styles.layoutMain}>
        {/* Table View */}
        <div style={{ flex: 1 }}>
          <div className="glass-panel" style={styles.tablePanel}>
            {loading ? (
              <div style={styles.tableLoading}>
                <RefreshCw className="spinning" size={28} color="#00f2fe" />
                <p style={{ marginTop: 10 }}>Loading job database...</p>
              </div>
            ) : jobs.length === 0 ? (
              <div style={styles.tableEmpty}>
                No jobs matching the current query.
              </div>
            ) : (
              <table style={styles.table}>
                <thead>
                  <tr style={styles.tableHeaderRow}>
                    <th>Job ID</th>
                    <th>Queue</th>
                    <th>Execution Type</th>
                    <th>Attempts</th>
                    <th>Scheduled Run</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.map((job) => (
                    <tr
                      key={job.id}
                      style={{
                        ...styles.tableRow,
                        ...(selectedJob?.id === job.id ? styles.selectedRow : {}),
                      }}
                      onClick={() => handleRowClick(job)}
                    >
                      <td style={{ fontFamily: 'monospace', fontSize: '0.85rem', color: '#00f2fe' }}>
                        {job.id.substring(0, 13)}...
                      </td>
                      <td>{job.queue.name}</td>
                      <td>
                        <span style={styles.typeBadge}>{job.type}</span>
                      </td>
                      <td>{job.retryCount} / {job.maxRetries}</td>
                      <td style={{ fontSize: '0.85rem', color: '#9ca3af' }}>
                        {job.runAt ? new Date(job.runAt).toLocaleString() : 'Immediate'}
                      </td>
                      <td>
                        <span className={`badge ${getStatusBadgeClass(job.status)}`}>
                          {job.status}
                        </span>
                      </td>
                      <td style={styles.actionsCell}>
                        {isAdmin ? (
                          <>
                            {job.status === 'FAILED' || job.status === 'CANCELLED' ? (
                              <button
                                className="btn btn-secondary btn-icon"
                                title="Retry manually"
                                onClick={(e) => handleRetryJob(job.id, e)}
                              >
                                <RotateCcw size={14} color="#10b981" />
                              </button>
                            ) : null}
                            {job.status === 'QUEUED' || job.status === 'SCHEDULED' ? (
                              <button
                                className="btn btn-secondary btn-icon"
                                title="Cancel job execution"
                                onClick={(e) => handleCancelJob(job.id, e)}
                              >
                                <XCircle size={14} color="#ef4444" />
                              </button>
                            ) : null}
                          </>
                        ) : (
                          <span style={{ color: '#6b7280', fontSize: '0.8rem' }}>None</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div style={styles.pagination}>
              <button
                className="btn btn-secondary"
                disabled={page === 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span style={styles.pageIndicator}>Page {page} of {totalPages}</span>
              <button
                className="btn btn-secondary"
                disabled={page === totalPages}
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              >
                Next
              </button>
            </div>
          )}
        </div>

        {/* Detailed Side Drawer */}
        {selectedJob && (
          <div className="glass-panel" style={styles.drawer}>
            <div style={styles.drawerHeader}>
              <div>
                <h3 style={styles.drawerTitle}>Execution Details</h3>
                <span style={styles.drawerJobId}>{selectedJob.id}</span>
              </div>
              <button
                style={styles.closeBtn}
                onClick={() => setSelectedJob(null)}
              >
                &times;
              </button>
            </div>

            <div style={styles.drawerBody}>
              {/* AI Diagnostic Summary */}
              {selectedJob.failureSummary && (
                <div style={{
                  background: 'rgba(239, 68, 68, 0.05)',
                  border: '1px solid rgba(239, 68, 68, 0.15)',
                  borderRadius: '8px',
                  padding: '16px',
                  marginBottom: '20px',
                  boxShadow: '0 0 15px rgba(239, 68, 68, 0.03)'
                }}>
                  <div style={{ fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', color: '#f87171' }}>
                    🤖 AI Diagnosis & Recommendation
                  </div>
                  <div style={{ fontSize: '0.85rem', lineHeight: '1.45', whiteSpace: 'pre-wrap', color: '#fca5a5', fontFamily: 'system-ui, sans-serif' }}>
                    {selectedJob.failureSummary.replace('### 🤖 AI Diagnostic Summary\n', '')}
                  </div>
                </div>
              )}
              {/* Properties list */}
              <div style={styles.drawerSection}>
                <h4 style={styles.sectionTitle}>Information</h4>
                <div style={styles.detailGrid}>
                  <span style={styles.detailLabel}>Queue Context</span>
                  <span style={styles.detailValue}>{selectedJob.queue.name}</span>

                  <span style={styles.detailLabel}>Execution Strategy</span>
                  <span style={styles.detailValue}>{selectedJob.type}</span>

                  <span style={styles.detailLabel}>Current Status</span>
                  <span style={{ ...styles.detailValue, fontWeight: 'bold' }}>{selectedJob.status}</span>

                  <span style={styles.detailLabel}>Retries Attempted</span>
                  <span style={styles.detailValue}>{selectedJob.retryCount} of {selectedJob.maxRetries}</span>
                </div>
              </div>

              {/* Payload box */}
              <div style={styles.drawerSection}>
                <h4 style={styles.sectionTitle}>Job Payload (JSON)</h4>
                <pre style={styles.payloadPre}>{selectedJob.payload}</pre>
              </div>

              {/* Executions log */}
              <div style={styles.drawerSection}>
                <h4 style={styles.sectionTitle}>Process Executions</h4>
                {logsLoading ? (
                  <p style={styles.sidebarEmpty}>Fetching attempt logs...</p>
                ) : selectedJobExecs.length === 0 ? (
                  <p style={styles.sidebarEmpty}>No execution cycles recorded yet.</p>
                ) : (
                  <div style={styles.execsList}>
                    {selectedJobExecs.map((exec) => (
                      <div key={exec.id} style={styles.execItem}>
                        <div style={styles.execHeader}>
                          <strong>Attempt #{exec.attemptNumber}</strong>
                          <span style={{ color: exec.status === 'SUCCESS' ? '#10b981' : '#ef4444', fontSize: '0.8rem', fontWeight: 'bold' }}>
                            {exec.status}
                          </span>
                        </div>
                        <p style={styles.execTime}>
                          Run: {new Date(exec.startedAt).toLocaleTimeString()} ({exec.durationMs}ms)
                        </p>
                        {exec.error && <pre style={styles.execError}>{exec.error}</pre>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Logs terminal */}
              <div style={styles.drawerSection}>
                <h4 style={styles.sectionTitle}><Terminal size={14} /> stdout Event Logs</h4>
                {logsLoading ? (
                  <p style={styles.sidebarEmpty}>Fetching event logs...</p>
                ) : selectedJobLogs.length === 0 ? (
                  <p style={styles.sidebarEmpty}>No diagnostic events emitted.</p>
                ) : (
                  <div style={styles.logTerminal}>
                    {selectedJobLogs.map((log) => (
                      <div key={log.id} style={styles.terminalLine}>
                        <span style={styles.lineTime}>[{new Date(log.timestamp).toLocaleTimeString()}]</span>
                        <span style={{ color: log.level === 'ERROR' ? '#f87171' : log.level === 'WARN' ? '#fbbf24' : '#60a5fa', marginRight: 4 }}>
                          {log.level}
                        </span>
                        <span>{log.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* CREATE JOB MODAL */}
      {showCreateForm && (
        <div style={styles.modalOverlay}>
          <div className="glass-panel" style={styles.modalCard}>
            <h2 style={styles.modalTitle}>Dispatch Background Job</h2>
            <form onSubmit={handleCreateJob}>
              <div className="form-group">
                <label>Target Queue</label>
                <select
                  className="form-control"
                  value={newJobQueue}
                  onChange={(e) => setNewJobQueue(e.target.value)}
                  required
                >
                  {queues.map((q) => (
                    <option key={q.id} value={q.id}>{q.name}</option>
                  ))}
                </select>
              </div>

              <div className="form-group">
                <label>Execution Strategy</label>
                <select
                  className="form-control"
                  value={newJobType}
                  onChange={(e) => setNewJobType(e.target.value)}
                >
                  <option value="IMMEDIATE">IMMEDIATE (Run as soon as claimed)</option>
                  <option value="DELAYED">DELAYED (Execute after relative delay)</option>
                  <option value="SCHEDULED">SCHEDULED (Execute at absolute time)</option>
                  <option value="RECURRING">RECURRING (Cron scheduled ticker)</option>
                  <option value="BATCH">BATCH (Queue multiple jobs concurrently)</option>
                </select>
              </div>

              {newJobType === 'DELAYED' && (
                <div className="form-group" style={styles.subFormGlow}>
                  <label><Clock size={14} /> Relative Delay (Seconds)</label>
                  <input
                    type="number"
                    className="form-control"
                    min="1"
                    value={newJobDelay}
                    onChange={(e) => setNewJobDelay(e.target.value)}
                    required
                  />
                </div>
              )}

              {newJobType === 'SCHEDULED' && (
                <div className="form-group" style={styles.subFormGlow}>
                  <label><Calendar size={14} /> Absolute Run Time</label>
                  <input
                    type="datetime-local"
                    className="form-control"
                    value={newJobRunAt}
                    onChange={(e) => setNewJobRunAt(e.target.value)}
                    required
                  />
                </div>
              )}

              {newJobType === 'RECURRING' && (
                <div className="form-group" style={styles.subFormGlow}>
                  <label><RotateCcw size={14} /> Cron Expression Pattern</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="*/5 * * * * (every 5 mins)"
                    value={newJobCron}
                    onChange={(e) => setNewJobCron(e.target.value)}
                    required
                  />
                </div>
              )}

              {newJobType === 'BATCH' ? (
                <>
                  <div className="form-group" style={styles.subFormGlow}>
                    <label>Batch Name Identifier</label>
                    <input
                      type="text"
                      className="form-control"
                      value={batchName}
                      onChange={(e) => setBatchName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="form-group" style={styles.subFormGlow}>
                    <label>Batch Payload Array (JSON Format)</label>
                    <textarea
                      className="form-control"
                      rows={6}
                      style={styles.textarea}
                      value={batchPayloads}
                      onChange={(e) => setBatchPayloads(e.target.value)}
                      required
                    />
                  </div>
                </>
              ) : (
                <div className="form-group">
                  <label>Task Payload Parameters (JSON Object)</label>
                  <textarea
                    className="form-control"
                    rows={5}
                    style={styles.textarea}
                    value={newJobPayload}
                    onChange={(e) => setNewJobPayload(e.target.value)}
                    required
                  />
                </div>
              )}

              {newJobType !== 'BATCH' && (
                <div className="form-group">
                  <label>Depends On Parent Job ID (Optional)</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="Enter UUID of parent job to depend on..."
                    value={dependsOnJobId}
                    onChange={(e) => setDependsOnJobId(e.target.value)}
                    style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)', color: 'white' }}
                  />
                </div>
              )}

              <div style={styles.modalButtons}>
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreateForm(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Queue Dispatch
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
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: {
    fontSize: '1.5rem',
    color: '#f3f4f6',
  },
  errorAlert: {
    background: 'rgba(239, 68, 68, 0.1)',
    border: '1px solid rgba(239, 68, 68, 0.2)',
    color: '#f87171',
    padding: '12px 20px',
    borderRadius: '8px',
    fontSize: '0.9rem',
  },
  filtersBar: {
    display: 'flex',
    padding: '16px 20px',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap' as const,
    gap: '16px',
  },
  searchForm: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    flex: '1 1 300px',
    background: 'rgba(255, 255, 255, 0.02)',
    border: '1px solid rgba(255, 255, 255, 0.05)',
    borderRadius: '8px',
    padding: '0 12px',
  },
  searchInput: {
    border: 'none',
    background: 'transparent',
    padding: '10px 0',
  },
  dropdownFilters: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    flexWrap: 'wrap' as const,
  },
  filterGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    background: 'rgba(255, 255, 255, 0.03)',
    border: '1px solid rgba(255, 255, 255, 0.06)',
    borderRadius: '8px',
    padding: '6px 12px',
  },
  filterSelect: {
    background: 'transparent',
    border: 'none',
    color: '#d1d5db',
    fontSize: '0.85rem',
    outline: 'none',
    cursor: 'pointer',
  },
  layoutMain: {
    display: 'flex',
    gap: '24px',
    alignItems: 'flex-start',
    flexWrap: 'wrap' as const,
  },
  tablePanel: {
    overflowX: 'auto' as const,
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse' as const,
    textAlign: 'left' as const,
  },
  tableHeaderRow: {
    borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
    fontSize: '0.85rem',
    color: '#9ca3af',
  },
  tableRow: {
    borderBottom: '1px solid rgba(255, 255, 255, 0.03)',
    fontSize: '0.9rem',
    cursor: 'pointer',
    transition: 'background 0.2s',
  },
  selectedRow: {
    background: 'rgba(0, 242, 254, 0.04)',
    borderColor: 'rgba(0, 242, 254, 0.2)',
  },
  typeBadge: {
    padding: '2px 6px',
    borderRadius: '4px',
    fontSize: '0.75rem',
    background: 'rgba(255, 255, 255, 0.05)',
    border: '1px solid rgba(255,255,255,0.1)',
    color: '#e5e7eb',
  },
  actionsCell: {
    display: 'flex',
    gap: '6px',
    padding: '12px 8px',
  },
  tableLoading: {
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'center',
    padding: '50px 0',
    color: '#9ca3af',
  },
  tableEmpty: {
    padding: '50px 0',
    textAlign: 'center' as const,
    color: '#6b7280',
  },
  pagination: {
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    gap: '20px',
    marginTop: '20px',
  },
  pageIndicator: {
    fontSize: '0.9rem',
    color: '#9ca3af',
  },
  drawer: {
    width: '100%',
    maxWidth: '420px',
    padding: '24px',
    flex: '1 1 350px',
    alignSelf: 'stretch',
  },
  drawerHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    borderBottom: '1px solid rgba(255, 255, 255, 0.05)',
    paddingBottom: '16px',
    marginBottom: '20px',
  },
  drawerTitle: {
    fontSize: '1.2rem',
    color: '#f3f4f6',
  },
  drawerJobId: {
    fontSize: '0.75rem',
    fontFamily: 'monospace',
    color: '#9ca3af',
  },
  closeBtn: {
    background: 'transparent',
    border: 'none',
    color: '#9ca3af',
    fontSize: '1.5rem',
    cursor: 'pointer',
  },
  drawerBody: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '24px',
  },
  drawerSection: {
    display: 'flex',
    flexDirection: 'column' as const,
  },
  sectionTitle: {
    fontSize: '0.85rem',
    color: '#9ca3af',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    marginBottom: '10px',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  },
  detailGrid: {
    display: 'grid',
    gridTemplateColumns: '120px 1fr',
    gap: '8px',
    fontSize: '0.85rem',
    color: '#e5e7eb',
  },
  detailLabel: {
    color: '#6b7280',
  },
  detailValue: {
    wordBreak: 'break-all' as const,
  },
  payloadPre: {
    background: '#040711',
    border: '1px solid rgba(255,255,255,0.04)',
    borderRadius: '6px',
    padding: '12px',
    fontFamily: 'monospace',
    fontSize: '0.8rem',
    color: '#00f2fe',
    overflowX: 'auto' as const,
    whiteSpace: 'pre-wrap' as const,
  },
  sidebarEmpty: {
    color: '#4b5563',
    fontSize: '0.8rem',
  },
  execsList: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '10px',
  },
  execItem: {
    background: 'rgba(255, 255, 255, 0.01)',
    border: '1px solid rgba(255,255,255,0.03)',
    borderRadius: '6px',
    padding: '10px',
  },
  execHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    fontSize: '0.85rem',
  },
  execTime: {
    fontSize: '0.75rem',
    color: '#6b7280',
    marginTop: '4px',
  },
  execError: {
    background: 'rgba(239, 68, 68, 0.05)',
    color: '#f87171',
    padding: '6px',
    fontSize: '0.75rem',
    borderRadius: '4px',
    marginTop: '6px',
    whiteSpace: 'pre-wrap' as const,
    fontFamily: 'monospace',
  },
  logTerminal: {
    background: '#02040a',
    border: '1px solid rgba(255, 255, 255, 0.05)',
    borderRadius: '6px',
    padding: '12px',
    fontFamily: 'monospace',
    fontSize: '0.75rem',
    maxHeight: '160px',
    overflowY: 'auto' as const,
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '4px',
  },
  terminalLine: {
    color: '#d1d5db',
    lineHeight: '1.4',
  },
  lineTime: {
    color: '#4b5563',
    marginRight: '6px',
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
    maxWidth: '520px',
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
  textarea: {
    fontFamily: 'monospace',
    fontSize: '0.85rem',
  },
  subFormGlow: {
    background: 'rgba(0, 242, 254, 0.02)',
    border: '1px solid rgba(0, 242, 254, 0.1)',
    padding: '12px',
    borderRadius: '8px',
    marginBottom: '20px',
  },
};
