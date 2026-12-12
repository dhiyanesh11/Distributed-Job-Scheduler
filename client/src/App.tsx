import React, { useEffect, useState } from 'react';
import { Auth } from './components/Auth';
import { Dashboard } from './components/Dashboard';
import { QueueManager } from './components/QueueManager';
import { JobExplorer } from './components/JobExplorer';
import { Cpu, LayoutDashboard, Sliders, Database, LogOut, Briefcase, ChevronDown, GitBranch } from 'lucide-react';
import { WorkflowExplorer } from './components/WorkflowExplorer';
import { API_BASE } from './api';

export const App: React.FC = () => {
  const [token, setToken] = useState<string | null>(localStorage.getItem('scheduler_token'));
  const [user, setUser] = useState<any>(JSON.parse(localStorage.getItem('scheduler_user') || 'null'));
  const [projects, setProjects] = useState<any[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [engineOnline, setEngineOnline] = useState(false);
  const [activeTab, setActiveTab] = useState<'overview' | 'queues' | 'jobs' | 'workflows'>('overview');
  const [showProjectDropdown, setShowProjectDropdown] = useState(false);

  useEffect(() => {
    if (token) {
      fetchProjects();
    }
  }, [token]);

  useEffect(() => {
    const checkEngine = async () => {
      try { const response = await fetch(`${API_BASE}/health`); setEngineOnline(response.ok); }
      catch { setEngineOnline(false); }
    };
    checkEngine();
    const timer = window.setInterval(checkEngine, 5000);
    return () => window.clearInterval(timer);
  }, []);

  const fetchProjects = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/projects`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setProjects(data);
        if (data.length > 0) {
          setActiveProjectId(data[0].id);
        }
      } else if (res.status === 401 || res.status === 403) {
        handleSignOut();
      }
    } catch (err) {
      console.error('Failed to fetch projects', err);
    }
  };

  const handleAuthSuccess = (newToken: string, newUser: { id: string; email: string; name: string }) => {
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem('scheduler_token', newToken);
    localStorage.setItem('scheduler_user', JSON.stringify(newUser));
  };

  const handleSignOut = () => {
    setToken(null);
    setUser(null);
    setProjects([]);
    setActiveProjectId('');
    localStorage.removeItem('scheduler_token');
    localStorage.removeItem('scheduler_user');
  };

  if (!token || !user) {
    return <Auth onAuthSuccess={handleAuthSuccess} />;
  }

  const activeProject = projects.find(p => p.id === activeProjectId);

  return (
    <div style={styles.appContainer}>
      {/* Sidebar Navigation */}
      <aside className="glass-panel" style={styles.sidebar}>
        <div style={styles.logoArea}>
          <div style={styles.logoCircle}>
            <Cpu size={20} color="#00f2fe" />
          </div>
          <span style={styles.logoText}>Durable Workflow Engine</span>
        </div>

        <nav style={styles.navigation}>
          <button
            style={{
              ...styles.navBtn,
              ...(activeTab === 'overview' ? styles.activeNavBtn : {}),
            }}
            onClick={() => setActiveTab('overview')}
          >
            <LayoutDashboard size={18} />
            <span>Overview</span>
          </button>

          <button
            style={{
              ...styles.navBtn,
              ...(activeTab === 'queues' ? styles.activeNavBtn : {}),
            }}
            onClick={() => setActiveTab('queues')}
          >
            <Sliders size={18} />
            <span>Queue Config</span>
          </button>

          <button
            style={{
              ...styles.navBtn,
              ...(activeTab === 'jobs' ? styles.activeNavBtn : {}),
            }}
            onClick={() => setActiveTab('jobs')}
          >
            <Database size={18} />
            <span>Job Explorer</span>
          </button>

          <button style={{ ...styles.navBtn, ...(activeTab === 'workflows' ? styles.activeNavBtn : {}) }} onClick={() => setActiveTab('workflows')}>
            <GitBranch size={18} />
            <span>Workflows</span>
          </button>
        </nav>

        <div style={styles.profileSection}>
          <div style={styles.profileInfo}>
            <span style={styles.profileName}>{user.name}</span>
            <span style={styles.profileEmail}>{user.email}</span>
          </div>
          <button style={styles.logoutBtn} onClick={handleSignOut}>
            <LogOut size={16} />
          </button>
        </div>
      </aside>

      {/* Main Panel Content */}
      <main style={styles.mainContent}>
        {/* Top Header */}
        <header style={styles.header}>
          {/* Project Selector */}
          <div style={styles.projectSelectorWrapper}>
            <div
              style={styles.projectSelector}
              onClick={() => setShowProjectDropdown(!showProjectDropdown)}
            >
              <Briefcase size={16} color="#00f2fe" />
              <span>{activeProject ? activeProject.name : 'Select Project'}</span>
              <ChevronDown size={14} color="#9ca3af" />
            </div>

            {showProjectDropdown && (
              <div className="glass-panel" style={styles.dropdown}>
                {projects.map((proj) => (
                  <div
                    key={proj.id}
                    style={{
                      ...styles.dropdownItem,
                      ...(activeProjectId === proj.id ? styles.activeDropdownItem : {}),
                    }}
                    onClick={() => {
                      setActiveProjectId(proj.id);
                      setShowProjectDropdown(false);
                    }}
                  >
                    {proj.name}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={styles.headerStatus}>
            <span style={{ ...styles.pulseDot, background: engineOnline ? '#10b981' : '#ef4444', boxShadow: engineOnline ? '0 0 8px #10b981' : '0 0 8px #ef4444' }}></span>
            <span style={{ fontSize: '0.85rem', color: '#9ca3af' }}>Engine status: {engineOnline ? 'Online' : 'Unavailable'}</span>
          </div>
        </header>

        {/* Dynamic Tab Body */}
        <div style={styles.pageBody}>
          {activeProjectId ? (
            <>
              {activeTab === 'overview' && (
                <Dashboard
                  token={token}
                  projectId={activeProjectId}
                  userRole={user.role}
                  onNavigateToJobs={() => setActiveTab('jobs')}
                />
              )}
              {activeTab === 'queues' && (
                <QueueManager token={token} projectId={activeProjectId} userRole={user.role} />
              )}
              {activeTab === 'jobs' && (
                <JobExplorer token={token} projectId={activeProjectId} userRole={user.role} />
              )}
              {activeTab === 'workflows' && (
                <WorkflowExplorer token={token} projectId={activeProjectId} userRole={user.role} />
              )}
            </>
          ) : (
            <div className="glass-panel" style={{ padding: 40, textAlign: 'center', color: '#9ca3af' }}>
              Initializing workspaces...
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

const styles = {
  appContainer: {
    display: 'flex',
    minHeight: '100vh',
  } as React.CSSProperties,
  sidebar: {
    width: '260px',
    display: 'flex',
    flexDirection: 'column' as const,
    borderLeft: 'none',
    borderTop: 'none',
    borderBottom: 'none',
    borderRadius: '0',
    padding: '24px',
    height: '100vh',
    position: 'fixed' as const,
    left: 0,
    top: 0,
    zIndex: 10,
  },
  logoArea: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    marginBottom: '40px',
  },
  logoCircle: {
    width: '36px',
    height: '36px',
    borderRadius: '8px',
    background: 'rgba(0, 242, 254, 0.08)',
    border: '1px solid rgba(0, 242, 254, 0.2)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoText: {
    fontFamily: 'Outfit, sans-serif',
    fontWeight: 'bold',
    fontSize: '1.1rem',
    background: 'linear-gradient(135deg, #fff 50%, #818cf8 100%)',
    WebkitBackgroundClip: 'text',
    WebkitTextFillColor: 'transparent',
  },
  navigation: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '10px',
    flex: 1,
  },
  navBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    background: 'transparent',
    border: 'none',
    color: '#9ca3af',
    padding: '12px 16px',
    borderRadius: '8px',
    fontSize: '0.95rem',
    cursor: 'pointer',
    textAlign: 'left' as const,
    transition: 'all 0.2s ease',
  },
  activeNavBtn: {
    background: 'rgba(0, 242, 254, 0.06)',
    color: '#00f2fe',
    fontWeight: '600',
    boxShadow: 'inset 0 0 10px rgba(0, 242, 254, 0.03)',
    borderLeft: '2px solid #00f2fe',
    borderTopLeftRadius: '0px',
    borderBottomLeftRadius: '0px',
  },
  profileSection: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: '20px',
    borderTop: '1px solid rgba(255, 255, 255, 0.05)',
  },
  profileInfo: {
    display: 'flex',
    flexDirection: 'column' as const,
    overflow: 'hidden',
  },
  profileName: {
    fontSize: '0.9rem',
    fontWeight: 'bold',
    color: '#e5e7eb',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
    overflow: 'hidden',
  },
  profileEmail: {
    fontSize: '0.75rem',
    color: '#6b7280',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
    overflow: 'hidden',
  },
  logoutBtn: {
    background: 'transparent',
    border: 'none',
    color: '#9ca3af',
    cursor: 'pointer',
    padding: '6px',
    borderRadius: '4px',
    transition: 'color 0.2s',
    display: 'flex',
    alignItems: 'center',
  },
  mainContent: {
    marginLeft: '260px',
    flex: 1,
    display: 'flex',
    flexDirection: 'column' as const,
    padding: '30px 40px',
    minHeight: '100vh',
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: '30px',
  },
  projectSelectorWrapper: {
    position: 'relative' as const,
  },
  projectSelector: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    background: 'rgba(255, 255, 255, 0.03)',
    border: '1px solid rgba(255, 255, 255, 0.06)',
    borderRadius: '10px',
    padding: '10px 16px',
    cursor: 'pointer',
    fontSize: '0.9rem',
    fontWeight: 'bold',
    color: '#e5e7eb',
    transition: 'background 0.2s',
  },
  dropdown: {
    position: 'absolute' as const,
    top: '46px',
    left: 0,
    width: '200px',
    padding: '8px',
    zIndex: 100,
    background: 'rgba(15, 20, 32, 0.95)',
  },
  dropdownItem: {
    padding: '10px 14px',
    borderRadius: '6px',
    fontSize: '0.85rem',
    color: '#9ca3af',
    cursor: 'pointer',
    transition: 'background 0.2s',
  },
  activeDropdownItem: {
    color: '#00f2fe',
    background: 'rgba(0, 242, 254, 0.05)',
  },
  headerStatus: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  },
  pulseDot: {
    width: '8px',
    height: '8px',
    background: '#10b981',
    borderRadius: '50%',
    display: 'inline-block',
    boxShadow: '0 0 8px #10b981',
  },
  pageBody: {
    flex: 1,
  },
};
