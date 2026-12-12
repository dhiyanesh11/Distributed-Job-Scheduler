package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
)

//go:embed migrations/*.sql
var schema embed.FS

type app struct{ db *sql.DB }
type taskDef struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Type        string          `json:"type"`
	Input       json.RawMessage `json:"input"`
	DependsOn   []string        `json:"dependsOn"`
	MaxAttempts int             `json:"maxAttempts"`
}
type submitDef struct {
	ProjectID      string    `json:"projectId"`
	Name           string    `json:"name"`
	IdempotencyKey string    `json:"idempotencyKey"`
	Tasks          []taskDef `json:"tasks"`
}
type workerDef struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Hostname    string `json:"hostname"`
	Concurrency int    `json:"concurrency"`
}
type claimDef struct {
	WorkerID     string `json:"workerId"`
	LeaseSeconds int    `json:"leaseSeconds"`
}
type ownership struct {
	WorkerID     string `json:"workerId"`
	FencingToken int64  `json:"fencingToken"`
}
type completeDef struct {
	ownership
	Output json.RawMessage `json:"output"`
}
type failDef struct {
	ownership
	Error string `json:"error"`
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if len(os.Args) > 1 && os.Args[1] == "worker" {
		runWorker(ctx)
		return
	}
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		dsn = "postgres://workflow:local-dev-only@localhost:5432/workflow?sslmode=disable"
	}
	db, err := openDatabase(dsn)
	if err != nil {
		slog.Error("open database", "error", err)
		os.Exit(1)
	}
	defer db.Close()
	db.SetMaxOpenConns(20)
	db.SetMaxIdleConns(5)
	for i := 0; i < 30; i++ {
		if err = db.PingContext(ctx); err == nil {
			break
		}
		time.Sleep(time.Second)
	}
	if err != nil {
		slog.Error("database unavailable", "error", err)
		os.Exit(1)
	}
	if err = applyMigrations(ctx, db); err != nil {
		slog.Error("apply migrations", "error", err)
		os.Exit(1)
	}
	a := &app{db: db}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		if err := db.PingContext(r.Context()); err != nil {
			writeError(w, 503, "database unavailable")
			return
		}
		writeJSON(w, 200, map[string]any{"status": "ok", "service": "durable-workflow-engine"})
	})
	mux.HandleFunc("POST /internal/workflows", a.submit)
	mux.HandleFunc("GET /internal/workflows", a.listWorkflows)
	mux.HandleFunc("GET /internal/workflows/{id}", a.getWorkflow)
	mux.HandleFunc("GET /internal/workflows/{id}/events", a.getEvents)
	mux.HandleFunc("POST /internal/workflows/{id}/cancel", a.cancelWorkflow)
	mux.HandleFunc("GET /internal/workers", a.getWorkers)
	mux.HandleFunc("POST /internal/workers/register", a.registerWorker)
	mux.HandleFunc("POST /internal/workers/{id}/heartbeat", a.heartbeatWorker)
	mux.HandleFunc("POST /internal/tasks/claim", a.claim)
	mux.HandleFunc("POST /internal/tasks/{id}/heartbeat", a.heartbeatTask)
	mux.HandleFunc("POST /internal/tasks/{id}/complete", a.complete)
	mux.HandleFunc("POST /internal/tasks/{id}/fail", a.fail)
	server := &http.Server{Addr: env("ENGINE_ADDR", ":7000"), Handler: logging(mux), ReadHeaderTimeout: 5 * time.Second}
	go a.recoverLoop(ctx)
	go func() {
		<-ctx.Done()
		c, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(c)
	}()
	slog.Info("engine listening", "addr", server.Addr)
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		slog.Error("server failed", "error", err)
		os.Exit(1)
	}
}

func applyMigrations(ctx context.Context, db *sql.DB) error {
	if _, err := db.ExecContext(ctx, `CREATE SCHEMA IF NOT EXISTS engine`); err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS engine_schema_migrations(version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`); err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock($1)`, int64(0x44574f524b464c4f)); err != nil {
		return err
	}
	files, err := schema.ReadDir("migrations")
	if err != nil {
		return err
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Name() < files[j].Name() })
	for _, file := range files {
		if file.IsDir() || !strings.HasSuffix(file.Name(), ".sql") {
			continue
		}
		var applied bool
		if err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM engine_schema_migrations WHERE version=$1)`, file.Name()).Scan(&applied); err != nil {
			return err
		}
		if applied {
			continue
		}
		migration, readErr := schema.ReadFile("migrations/" + file.Name())
		if readErr != nil {
			return readErr
		}
		for _, statement := range strings.Split(string(migration), ";") {
			if strings.TrimSpace(statement) == "" {
				continue
			}
			if _, err = tx.ExecContext(ctx, statement); err != nil {
				return fmt.Errorf("migration %s: %w", file.Name(), err)
			}
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO engine_schema_migrations(version) VALUES($1)`, file.Name()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func openDatabase(dsn string) (*sql.DB, error) {
	config, err := pgx.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	config.RuntimeParams["search_path"] = "engine,public"
	return sql.OpenDB(stdlib.GetConnector(*config)), nil
}

func (a *app) submit(w http.ResponseWriter, r *http.Request) {
	var d submitDef
	if !decode(w, r, &d) {
		return
	}
	d.ProjectID = strings.TrimSpace(d.ProjectID)
	d.Name = strings.TrimSpace(d.Name)
	d.IdempotencyKey = strings.TrimSpace(d.IdempotencyKey)
	if d.ProjectID == "" || d.Name == "" || d.IdempotencyKey == "" || len(d.Tasks) == 0 || len(d.Tasks) > 10000 {
		writeError(w, 400, "projectId, name, idempotencyKey and 1..10000 tasks are required")
		return
	}
	if len(d.IdempotencyKey) > 200 {
		writeError(w, 400, "idempotency key too long")
		return
	}
	if err := validateDAG(d.Tasks); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	canonical, _ := json.Marshal(d)
	sum := sha256.Sum256(canonical)
	hash := hex.EncodeToString(sum[:])
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, 500, "database transaction failed")
		return
	}
	defer tx.Rollback()
	wid := uuid.NewString()
	_, err = tx.ExecContext(r.Context(), `INSERT INTO workflows(id,project_id,name,idempotency_key,definition_hash,status) VALUES($1,$2,$3,$4,$5,'PENDING') ON CONFLICT(project_id,idempotency_key) DO NOTHING`, wid, d.ProjectID, d.Name, d.IdempotencyKey, hash)
	if err != nil {
		writeError(w, 500, "workflow persistence failed")
		return
	}
	var existingID, existingHash string
	err = tx.QueryRowContext(r.Context(), `SELECT id::text,definition_hash FROM workflows WHERE project_id=$1 AND idempotency_key=$2`, d.ProjectID, d.IdempotencyKey).Scan(&existingID, &existingHash)
	if err != nil {
		writeError(w, 500, "workflow lookup failed")
		return
	}
	if existingID != wid {
		if existingHash != hash {
			writeError(w, 409, "idempotency key already used with a different definition")
			return
		}
		_ = tx.Commit()
		writeJSON(w, 200, map[string]string{"id": existingID, "status": "EXISTING"})
		return
	}
	idMap := map[string]string{}
	for _, t := range d.Tasks {
		id := uuid.NewString()
		if _, ok := idMap[t.ID]; ok {
			writeError(w, 400, "task IDs must be unique")
			return
		}
		idMap[t.ID] = id
	}
	for _, t := range d.Tasks {
		id := idMap[t.ID]
		typ := strings.TrimSpace(t.Type)
		if typ == "" {
			typ = "echo"
		}
		if typ != "echo" && typ != "sleep" && typ != "http_get" {
			writeError(w, 400, "unsupported task type: "+typ)
			return
		}
		name := strings.TrimSpace(t.Name)
		if name == "" {
			name = typ
		}
		input := t.Input
		if len(input) == 0 {
			input = json.RawMessage(`{}`)
		}
		var inputObject map[string]json.RawMessage
		if !json.Valid(input) || json.Unmarshal(input, &inputObject) != nil || inputObject == nil {
			writeError(w, 400, "task input must be a JSON object")
			return
		}
		attempts := t.MaxAttempts
		if attempts == 0 {
			attempts = 3
		}
		if attempts < 1 || attempts > 100 {
			writeError(w, 400, "maxAttempts must be between 1 and 100")
			return
		}
		_, err = tx.ExecContext(r.Context(), `INSERT INTO tasks(id,workflow_id,name,task_type,input,status,max_attempts) VALUES($1,$2,$3,$4,$5::jsonb,'PENDING',$6)`, id, wid, name, typ, string(input), attempts)
		if err != nil {
			writeError(w, 400, "task could not be stored")
			return
		}
		for _, dep := range t.DependsOn {
			parent, ok := idMap[dep]
			if !ok || parent == id {
				writeError(w, 400, "dependency refers to a missing or identical task")
				return
			}
			if _, err = tx.ExecContext(r.Context(), `INSERT INTO task_dependencies(task_id,depends_on_task_id) VALUES($1,$2)`, id, parent); err != nil {
				writeError(w, 400, "invalid dependency")
				return
			}
		}
		_, _ = tx.ExecContext(r.Context(), `INSERT INTO events(workflow_id,task_id,event_type,payload) VALUES($1,$2,'TASK_CREATED','{}'::jsonb)`, wid, id)
	}
	_, _ = tx.ExecContext(r.Context(), `INSERT INTO events(workflow_id,event_type,payload) VALUES($1,'WORKFLOW_SUBMITTED',$2::jsonb)`, wid, string(canonical))
	if err = tx.Commit(); err != nil {
		writeError(w, 500, "workflow commit failed")
		return
	}
	writeJSON(w, 201, map[string]string{"id": wid, "status": "PENDING"})
}

func validateDAG(tasks []taskDef) error {
	ids := map[string]bool{}
	indegree := map[string]int{}
	children := map[string][]string{}
	for _, t := range tasks {
		if strings.TrimSpace(t.ID) == "" {
			return fmt.Errorf("every task needs an id")
		}
		if ids[t.ID] {
			return fmt.Errorf("task IDs must be unique")
		}
		ids[t.ID] = true
	}
	for _, t := range tasks {
		seen := map[string]bool{}
		for _, p := range t.DependsOn {
			if !ids[p] {
				return fmt.Errorf("task %s depends on unknown task %s", t.ID, p)
			}
			if p == t.ID || seen[p] {
				return fmt.Errorf("invalid duplicate or self dependency")
			}
			seen[p] = true
			indegree[t.ID]++
			children[p] = append(children[p], t.ID)
		}
	}
	ready := []string{}
	for id := range ids {
		if indegree[id] == 0 {
			ready = append(ready, id)
		}
	}
	visited := 0
	for len(ready) > 0 {
		id := ready[0]
		ready = ready[1:]
		visited++
		for _, c := range children[id] {
			indegree[c]--
			if indegree[c] == 0 {
				ready = append(ready, c)
			}
		}
	}
	if visited != len(tasks) {
		return fmt.Errorf("workflow dependencies contain a cycle")
	}
	return nil
}

func (a *app) getWorkflow(w http.ResponseWriter, r *http.Request) {
	id, ok := requireUUID(w, r)
	if !ok {
		return
	}
	var wf map[string]any
	var project, name, status string
	var created time.Time
	var started, completed sql.NullTime
	err := a.db.QueryRowContext(r.Context(), `SELECT id::text,project_id,name,status,created_at,started_at,completed_at FROM workflows WHERE id=$1`, id).Scan(&id, &project, &name, &status, &created, &started, &completed)
	if err == sql.ErrNoRows {
		writeError(w, 404, "workflow not found")
		return
	}
	if err != nil {
		writeError(w, 500, "workflow lookup failed")
		return
	}
	wf = map[string]any{"id": id, "projectId": project, "name": name, "status": status, "createdAt": created}
	if started.Valid {
		wf["startedAt"] = started.Time
	}
	if completed.Valid {
		wf["completedAt"] = completed.Time
	}
	rows, err := a.db.QueryContext(r.Context(), `SELECT id::text,name,task_type,status,input,output,attempts,max_attempts,last_error,run_after,lease_until,fencing_token FROM tasks WHERE workflow_id=$1 ORDER BY created_at,id`, id)
	if err != nil {
		writeError(w, 500, "task query failed")
		return
	}
	defer rows.Close()
	tasks := []map[string]any{}
	for rows.Next() {
		var tid, tn, typ, st string
		var in []byte
		var out []byte
		var attempts, max int
		var last sql.NullString
		var run time.Time
		var lease sql.NullTime
		var fence int64
		if err = rows.Scan(&tid, &tn, &typ, &st, &in, &out, &attempts, &max, &last, &run, &lease, &fence); err != nil {
			writeError(w, 500, "task scan failed")
			return
		}
		var input any
		_ = json.Unmarshal(in, &input)
		var output any
		if len(out) > 0 {
			_ = json.Unmarshal(out, &output)
		}
		t := map[string]any{"id": tid, "name": tn, "type": typ, "status": st, "input": input, "attempts": attempts, "maxAttempts": max, "runAfter": run, "fencingToken": fence}
		if output != nil {
			t["output"] = output
		}
		if last.Valid {
			t["lastError"] = last.String
		}
		if lease.Valid {
			t["leaseUntil"] = lease.Time
		}
		tasks = append(tasks, t)
	}
	if err = rows.Err(); err != nil {
		writeError(w, 500, "task query failed")
		return
	}
	depRows, err := a.db.QueryContext(r.Context(), `SELECT task_id::text,depends_on_task_id::text FROM task_dependencies WHERE task_id IN (SELECT id FROM tasks WHERE workflow_id=$1)`, id)
	if err != nil {
		writeError(w, 500, "dependency query failed")
		return
	}
	dependencies := map[string][]string{}
	for depRows.Next() {
		var taskID, parentID string
		if err = depRows.Scan(&taskID, &parentID); err != nil {
			_ = depRows.Close()
			writeError(w, 500, "dependency scan failed")
			return
		}
		dependencies[taskID] = append(dependencies[taskID], parentID)
	}
	if err = depRows.Err(); err != nil {
		_ = depRows.Close()
		writeError(w, 500, "dependency query failed")
		return
	}
	if err = depRows.Close(); err != nil {
		writeError(w, 500, "dependency query failed")
		return
	}
	for _, task := range tasks {
		if deps, ok := dependencies[task["id"].(string)]; ok {
			task["dependsOn"] = deps
		} else {
			task["dependsOn"] = []string{}
		}
	}
	wf["tasks"] = tasks
	writeJSON(w, 200, wf)
}

func (a *app) getEvents(w http.ResponseWriter, r *http.Request) {
	id, ok := requireUUID(w, r)
	if !ok {
		return
	}
	rows, err := a.db.QueryContext(r.Context(), `SELECT id,task_id::text,event_type,attempt,payload,created_at FROM events WHERE workflow_id=$1 ORDER BY id`, id)
	if err != nil {
		writeError(w, 500, "event query failed")
		return
	}
	defer rows.Close()
	events := []map[string]any{}
	for rows.Next() {
		var id int64
		var task sql.NullString
		var typ string
		var attempt int
		var p []byte
		var at time.Time
		if err = rows.Scan(&id, &task, &typ, &attempt, &p, &at); err != nil {
			writeError(w, 500, "event scan failed")
			return
		}
		var payload any
		_ = json.Unmarshal(p, &payload)
		e := map[string]any{"id": id, "type": typ, "attempt": attempt, "payload": payload, "createdAt": at}
		if task.Valid {
			e["taskId"] = task.String
		}
		events = append(events, e)
	}
	writeJSON(w, 200, events)
}

func (a *app) listWorkflows(w http.ResponseWriter, r *http.Request) {
	project := r.URL.Query().Get("projectId")
	if project == "" {
		writeError(w, 400, "projectId is required")
		return
	}
	rows, err := a.db.QueryContext(r.Context(), `SELECT id::text,project_id,name,status,created_at,started_at,completed_at FROM workflows WHERE project_id=$1 ORDER BY created_at DESC LIMIT 100`, project)
	if err != nil {
		writeError(w, 500, "workflow query failed")
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, p, name, status string
		var created time.Time
		var started, completed sql.NullTime
		if err = rows.Scan(&id, &p, &name, &status, &created, &started, &completed); err != nil {
			writeError(w, 500, "workflow scan failed")
			return
		}
		item := map[string]any{"id": id, "projectId": p, "name": name, "status": status, "createdAt": created}
		if started.Valid {
			item["startedAt"] = started.Time
		}
		if completed.Valid {
			item["completedAt"] = completed.Time
		}
		items = append(items, item)
	}
	writeJSON(w, 200, items)
}

func (a *app) cancelWorkflow(w http.ResponseWriter, r *http.Request) {
	id, ok := requireUUID(w, r)
	if !ok {
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, 500, "database transaction failed")
		return
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(r.Context(), `UPDATE workflows SET status='CANCELLED',completed_at=now() WHERE id=$1 AND status IN ('PENDING','RUNNING')`, id)
	if err != nil {
		writeError(w, 500, "cancel failed")
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		writeError(w, 409, "workflow missing or already finished")
		return
	}
	_, _ = tx.ExecContext(r.Context(), `UPDATE tasks SET status='CANCELLED',lease_until=NULL,worker_id=NULL WHERE workflow_id=$1 AND status IN ('PENDING','RETRY_WAIT')`, id)
	_, _ = tx.ExecContext(r.Context(), `UPDATE tasks SET fencing_token=fencing_token+1,lease_until=NULL,worker_id=NULL,status='CANCELLED' WHERE workflow_id=$1 AND status='RUNNING'`, id)
	_, _ = tx.ExecContext(r.Context(), `INSERT INTO events(workflow_id,event_type) VALUES($1,'WORKFLOW_CANCELLED')`, id)
	if err = tx.Commit(); err != nil {
		writeError(w, 500, "cancel commit failed")
		return
	}
	writeJSON(w, 200, map[string]string{"status": "CANCELLED"})
}

func (a *app) registerWorker(w http.ResponseWriter, r *http.Request) {
	var d workerDef
	if !decode(w, r, &d) {
		return
	}
	if d.ID == "" {
		d.ID = uuid.NewString()
	}
	if _, err := uuid.Parse(d.ID); err != nil {
		writeError(w, 400, "worker id must be a UUID")
		return
	}
	if d.Name == "" {
		d.Name = "worker"
	}
	if d.Hostname == "" {
		d.Hostname = "unknown"
	}
	if d.Concurrency < 1 || d.Concurrency > 1000 {
		writeError(w, 400, "concurrency must be between 1 and 1000")
		return
	}
	_, err := a.db.ExecContext(r.Context(), `INSERT INTO workers(id,name,hostname,concurrency_limit,last_heartbeat,status) VALUES($1,$2,$3,$4,now(),'ACTIVE') ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,hostname=EXCLUDED.hostname,concurrency_limit=EXCLUDED.concurrency_limit,last_heartbeat=now(),status='ACTIVE'`, d.ID, d.Name, d.Hostname, d.Concurrency)
	if err != nil {
		writeError(w, 500, "worker registration failed")
		return
	}
	writeJSON(w, 201, d)
}

func (a *app) heartbeatWorker(w http.ResponseWriter, r *http.Request) {
	id, ok := requireUUID(w, r)
	if !ok {
		return
	}
	res, err := a.db.ExecContext(r.Context(), `UPDATE workers SET last_heartbeat=now(),status='ACTIVE' WHERE id=$1`, id)
	if err != nil {
		writeError(w, 500, "heartbeat failed")
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		writeError(w, 404, "worker not found")
		return
	}
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

func (a *app) getWorkers(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.QueryContext(r.Context(), `SELECT w.id::text,w.name,w.hostname,CASE WHEN w.last_heartbeat>=now()-interval '15 seconds' THEN w.status ELSE 'INACTIVE' END,w.concurrency_limit,w.last_heartbeat,COUNT(t.id) FILTER (WHERE t.status='RUNNING') FROM workers w LEFT JOIN tasks t ON t.worker_id=w.id GROUP BY w.id ORDER BY w.name`)
	if err != nil {
		writeError(w, 500, "worker query failed")
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		var id, name, host, status string
		var concurrency, running int
		var last time.Time
		if err = rows.Scan(&id, &name, &host, &status, &concurrency, &last, &running); err != nil {
			writeError(w, 500, "worker scan failed")
			return
		}
		list = append(list, map[string]any{"id": id, "name": name, "hostname": host, "status": status, "concurrency": concurrency, "runningJobs": running, "lastHeartbeat": last})
	}
	writeJSON(w, 200, list)
}

func (a *app) claim(w http.ResponseWriter, r *http.Request) {
	var d claimDef
	if !decode(w, r, &d) {
		return
	}
	if _, err := uuid.Parse(d.WorkerID); err != nil {
		writeError(w, 400, "workerId must be a UUID")
		return
	}
	if d.LeaseSeconds < 5 || d.LeaseSeconds > 300 {
		d.LeaseSeconds = 15
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, 500, "claim transaction failed")
		return
	}
	defer tx.Rollback()
	var id, workflow, name, typ, worker string
	var input []byte
	var attempt, max int
	var fence int64
	err = tx.QueryRowContext(r.Context(), `WITH candidate AS (SELECT t.id FROM tasks t JOIN workflows w ON w.id=t.workflow_id JOIN workers wr ON wr.id=$1 WHERE t.status IN ('PENDING','RETRY_WAIT') AND t.run_after<=now() AND w.status IN ('PENDING','RUNNING') AND (SELECT COUNT(*) FROM tasks owned WHERE owned.worker_id=$1 AND owned.status='RUNNING')<wr.concurrency_limit AND NOT EXISTS (SELECT 1 FROM task_dependencies d JOIN tasks p ON p.id=d.depends_on_task_id WHERE d.task_id=t.id AND p.status<>'COMPLETED') ORDER BY t.run_after,t.created_at FOR UPDATE OF t SKIP LOCKED LIMIT 1) UPDATE tasks t SET status='RUNNING',worker_id=$1,attempts=attempts+1,fencing_token=fencing_token+1,lease_until=now()+($2*interval '1 second') FROM candidate c WHERE t.id=c.id RETURNING t.id::text,t.workflow_id::text,t.name,t.task_type,t.input,t.attempts,t.max_attempts,t.fencing_token,t.worker_id::text`, d.WorkerID, d.LeaseSeconds).Scan(&id, &workflow, &name, &typ, &input, &attempt, &max, &fence, &worker)
	if err == sql.ErrNoRows {
		_ = tx.Commit()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		writeError(w, 500, "task claim failed")
		return
	}
	if _, err = tx.ExecContext(r.Context(), `UPDATE workflows SET status='RUNNING',started_at=COALESCE(started_at,now()) WHERE id=$1 AND status='PENDING'`, workflow); err != nil {
		slog.Error("update workflow after task claim", "error", err)
		writeError(w, 500, "workflow claim update failed")
		return
	}
	if _, err = tx.ExecContext(r.Context(), `INSERT INTO events(workflow_id,task_id,event_type,attempt,payload) VALUES($1,$2,'TASK_CLAIMED',$3,jsonb_build_object('workerId',$4::text,'fencingToken',$5::bigint))`, workflow, id, attempt, worker, fence); err != nil {
		slog.Error("record task claim event", "error", err)
		writeError(w, 500, "claim event persistence failed")
		return
	}
	if err = tx.Commit(); err != nil {
		slog.Error("commit task claim", "error", err)
		writeError(w, 500, "claim commit failed")
		return
	}
	writeJSON(w, 200, map[string]any{"id": id, "workflowId": workflow, "idempotencyKey": workflow + ":" + id, "name": name, "type": typ, "input": json.RawMessage(input), "attempt": attempt, "maxAttempts": max, "workerId": worker, "fencingToken": fence})
}

func (a *app) heartbeatTask(w http.ResponseWriter, r *http.Request) {
	id, ok := requireUUID(w, r)
	if !ok {
		return
	}
	var d ownership
	if !decode(w, r, &d) {
		return
	}
	if _, err := uuid.Parse(d.WorkerID); err != nil {
		writeError(w, 400, "workerId must be a UUID")
		return
	}
	res, err := a.db.ExecContext(r.Context(), `UPDATE tasks SET lease_until=now()+15*interval '1 second' WHERE id=$1 AND status='RUNNING' AND worker_id=$2 AND fencing_token=$3 AND lease_until>now()`, id, d.WorkerID, d.FencingToken)
	if err != nil {
		writeError(w, 500, "task heartbeat failed")
		return
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		writeError(w, 409, "task lease lost")
		return
	}
	writeJSON(w, 200, map[string]string{"status": "ok"})
}

func (a *app) complete(w http.ResponseWriter, r *http.Request) {
	id, ok := requireUUID(w, r)
	if !ok {
		return
	}
	var d completeDef
	if !decode(w, r, &d) {
		return
	}
	if len(d.Output) == 0 {
		d.Output = json.RawMessage(`null`)
	}
	if !json.Valid(d.Output) {
		writeError(w, 400, "output must be valid JSON")
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, 500, "completion transaction failed")
		return
	}
	defer tx.Rollback()
	if _, err := uuid.Parse(d.WorkerID); err != nil {
		writeError(w, 400, "workerId must be a UUID")
		return
	}
	var workflow string
	var attempt int
	err = tx.QueryRowContext(r.Context(), `UPDATE tasks SET status='COMPLETED',output=$1::jsonb,completed_at=now(),lease_until=NULL,worker_id=NULL WHERE id=$2 AND status='RUNNING' AND worker_id=$3 AND fencing_token=$4 AND lease_until>now() RETURNING workflow_id::text,attempts`, string(d.Output), id, d.WorkerID, d.FencingToken).Scan(&workflow, &attempt)
	if err == sql.ErrNoRows {
		writeError(w, 409, "stale worker claim rejected")
		return
	}
	if err != nil {
		writeError(w, 500, "task completion failed")
		return
	}
	_, _ = tx.ExecContext(r.Context(), `INSERT INTO events(workflow_id,task_id,event_type,attempt,payload) VALUES($1,$2,'TASK_COMPLETED',$3,$4::jsonb)`, workflow, id, attempt, string(d.Output))
	refreshWorkflow(tx, r.Context(), workflow)
	if err = tx.Commit(); err != nil {
		writeError(w, 500, "completion commit failed")
		return
	}
	writeJSON(w, 200, map[string]string{"status": "COMPLETED"})
}

func (a *app) fail(w http.ResponseWriter, r *http.Request) {
	id, ok := requireUUID(w, r)
	if !ok {
		return
	}
	var d failDef
	if !decode(w, r, &d) {
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, 500, "failure transaction failed")
		return
	}
	defer tx.Rollback()
	if _, err := uuid.Parse(d.WorkerID); err != nil {
		writeError(w, 400, "workerId must be a UUID")
		return
	}
	var workflow string
	var attempt, max int
	err = tx.QueryRowContext(r.Context(), `SELECT workflow_id::text,attempts,max_attempts FROM tasks WHERE id=$1 AND status='RUNNING' AND worker_id=$2 AND fencing_token=$3 AND lease_until>now() FOR UPDATE`, id, d.WorkerID, d.FencingToken).Scan(&workflow, &attempt, &max)
	if err == sql.ErrNoRows {
		writeError(w, 409, "stale worker claim rejected")
		return
	}
	if err != nil {
		writeError(w, 500, "task lookup failed")
		return
	}
	status := "FAILED"
	var runAfter any
	if attempt < max {
		status = "RETRY_WAIT"
		delay := time.Duration(1<<min(attempt-1, 8)) * time.Second
		runAfter = time.Now().Add(delay + time.Duration(rand.Intn(500))*time.Millisecond)
	}
	err = tx.QueryRowContext(r.Context(), `UPDATE tasks SET status=$1,last_error=$2,run_after=COALESCE($3,run_after),lease_until=NULL,worker_id=NULL,completed_at=CASE WHEN $1='FAILED' THEN now() ELSE NULL END WHERE id=$4 AND fencing_token=$5 RETURNING workflow_id::text`, status, d.Error, runAfter, id, d.FencingToken).Scan(&workflow)
	if err != nil {
		writeError(w, 500, "task failure update failed")
		return
	}
	_, _ = tx.ExecContext(r.Context(), `INSERT INTO events(workflow_id,task_id,event_type,attempt,payload) VALUES($1,$2,$3,$4,jsonb_build_object('error',$5::text))`, workflow, id, status, attempt, d.Error)
	if status == "FAILED" {
		blockDescendants(tx, r.Context(), workflow, id)
	}
	refreshWorkflow(tx, r.Context(), workflow)
	if err = tx.Commit(); err != nil {
		writeError(w, 500, "failure commit failed")
		return
	}
	writeJSON(w, 200, map[string]any{"status": status, "retryAt": runAfter})
}

func refreshWorkflow(tx *sql.Tx, ctx context.Context, id string) {
	_, _ = tx.ExecContext(ctx, `UPDATE workflows SET status=CASE WHEN NOT EXISTS(SELECT 1 FROM tasks WHERE workflow_id=$1 AND status NOT IN ('COMPLETED','FAILED','BLOCKED')) AND EXISTS(SELECT 1 FROM tasks WHERE workflow_id=$1 AND status IN ('FAILED','BLOCKED')) THEN 'FAILED' WHEN NOT EXISTS(SELECT 1 FROM tasks WHERE workflow_id=$1 AND status<>'COMPLETED') THEN 'COMPLETED' ELSE 'RUNNING' END,completed_at=CASE WHEN NOT EXISTS(SELECT 1 FROM tasks WHERE workflow_id=$1 AND status NOT IN ('COMPLETED','FAILED','BLOCKED')) THEN now() ELSE NULL END WHERE id=$1 AND status<>'CANCELLED'`, id)
}

func (a *app) recoverLoop(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			a.recoverExpired(ctx)
		}
	}
}
func (a *app) recoverExpired(ctx context.Context) {
	_, _ = a.db.ExecContext(ctx, `UPDATE workers SET status='INACTIVE' WHERE status='ACTIVE' AND last_heartbeat<now()-interval '15 seconds'`)
	rows, err := a.db.QueryContext(ctx, `SELECT id::text,workflow_id::text,attempts,max_attempts FROM tasks WHERE status='RUNNING' AND lease_until<now() LIMIT 250`)
	if err != nil {
		slog.Error("lease scan", "error", err)
		return
	}
	type expired struct {
		id, wf       string
		attempt, max int
	}
	list := []expired{}
	for rows.Next() {
		var x expired
		if rows.Scan(&x.id, &x.wf, &x.attempt, &x.max) == nil {
			list = append(list, x)
		}
	}
	_ = rows.Close()
	for _, x := range list {
		status := "FAILED"
		delay := time.Duration(0)
		if x.attempt < x.max {
			status = "RETRY_WAIT"
			delay = time.Duration(1<<min(x.attempt-1, 8)) * time.Second
		}
		res, e := a.db.ExecContext(ctx, `UPDATE tasks SET status=$1,worker_id=NULL,lease_until=NULL,last_error='worker lease expired',run_after=now()+$2*interval '1 second',completed_at=CASE WHEN $1='FAILED' THEN now() ELSE NULL END,fencing_token=fencing_token+1 WHERE id=$3 AND status='RUNNING' AND lease_until<now()`, status, delay.Seconds(), x.id)
		if e != nil {
			continue
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			continue
		}
		_, _ = a.db.ExecContext(ctx, `INSERT INTO events(workflow_id,task_id,event_type,attempt,payload) VALUES($1,$2,'LEASE_EXPIRED',$3,'{}'::jsonb)`, x.wf, x.id, x.attempt)
		tx, e := a.db.BeginTx(ctx, nil)
		if e == nil {
			if status == "FAILED" {
				blockDescendants(tx, ctx, x.wf, x.id)
			}
			refreshWorkflow(tx, ctx, x.wf)
			_ = tx.Commit()
		}
	}
}

func requireUUID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if _, err := uuid.Parse(id); err != nil {
		writeError(w, http.StatusBadRequest, "id must be a UUID")
		return "", false
	}
	return id, true
}

func blockDescendants(tx *sql.Tx, ctx context.Context, workflowID, failedTaskID string) {
	_, _ = tx.ExecContext(ctx, `WITH RECURSIVE downstream(id) AS (SELECT task_id FROM task_dependencies WHERE depends_on_task_id=$2 UNION SELECT d.task_id FROM task_dependencies d JOIN downstream x ON d.depends_on_task_id=x.id) UPDATE tasks SET status='BLOCKED',completed_at=now(),lease_until=NULL,worker_id=NULL WHERE workflow_id=$1 AND id IN(SELECT id FROM downstream) AND status IN ('PENDING','RETRY_WAIT')`, workflowID, failedTaskID)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 20<<20)
	defer r.Body.Close()
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(v); err != nil {
		writeError(w, 400, "invalid JSON request")
		return false
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		writeError(w, 400, "request must contain one JSON value")
		return false
	}
	return true
}
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
func logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		slog.Info("http", "method", r.Method, "path", r.URL.Path, "duration", time.Since(start).String())
	})
}
