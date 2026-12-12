package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
)

func integrationApp(t *testing.T) *app {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL integration tests")
	}
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	if err := applyMigrations(ctx, db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return &app{db: db}
}

func seedOneTask(t *testing.T, a *app, status string, attempts int, lease time.Time) (string, string) {
	t.Helper()
	wf, task, worker := uuid.NewString(), uuid.NewString(), uuid.NewString()
	_, err := a.db.Exec(`INSERT INTO workflows(id,project_id,name,idempotency_key,definition_hash,status) VALUES($1,'test-project','integration',concat('key-',$1::text),'hash','RUNNING')`, wf)
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.db.Exec(`INSERT INTO workers(id,name,hostname,concurrency_limit,last_heartbeat) VALUES($1,'integration-worker','test-host',2,now())`, worker)
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.db.Exec(`INSERT INTO tasks(id,workflow_id,name,task_type,status,attempts,max_attempts,worker_id,fencing_token,lease_until) VALUES($1,$2,'integration-task','echo',$3,$4,3,$5,1,$6)`, task, wf, status, attempts, worker, lease)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = a.db.Exec(`DELETE FROM workflows WHERE id=$1`, wf)
		_, _ = a.db.Exec(`DELETE FROM workers WHERE id=$1`, worker)
	})
	return wf, task
}

func TestPostgresConcurrentClaimRejectsStaleCompletion(t *testing.T) {
	a := integrationApp(t)
	wf, task := seedOneTask(t, a, "PENDING", 0, time.Now().Add(time.Hour))
	// A PENDING task is claimable regardless of its existing lease timestamp.
	var worker2 string = uuid.NewString()
	_, err := a.db.Exec(`INSERT INTO workers(id,name,hostname,concurrency_limit,last_heartbeat) VALUES($1,'second-worker','test-host',2,now())`, worker2)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = a.db.Exec(`DELETE FROM workers WHERE id=$1`, worker2) })
	type result struct {
		status int
		data   map[string]any
	}
	results := make(chan result, 2)
	for _, wid := range []string{workerIDForTask(t, a, task), worker2} {
		go func(id string) {
			body, _ := json.Marshal(claimDef{WorkerID: id, LeaseSeconds: 15})
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/internal/tasks/claim", bytes.NewReader(body))
			a.claim(rec, req)
			var data map[string]any
			if rec.Body.Len() > 0 {
				_ = json.Unmarshal(rec.Body.Bytes(), &data)
			}
			results <- result{rec.Code, data}
		}(wid)
	}
	claimed := []result{}
	for i := 0; i < 2; i++ {
		r := <-results
		if r.status == http.StatusOK {
			claimed = append(claimed, r)
		} else if r.status != http.StatusNoContent {
			t.Fatalf("unexpected claim status %d: %s", r.status, r.data)
		}
	}
	if len(claimed) != 1 {
		t.Fatalf("expected exactly one claim, got %d", len(claimed))
	}
	got := claimed[0].data
	var fence float64 = got["fencingToken"].(float64)
	id := got["id"].(string)
	wid := got["workerId"].(string)
	stale := httptest.NewRecorder()
	staleReq := httptest.NewRequest(http.MethodPost, "/internal/tasks/"+id+"/complete", bytes.NewReader(mustJSON(completeDef{ownership: ownership{WorkerID: wid, FencingToken: int64(fence) + 1}, Output: json.RawMessage(`{"stale":true}`)})))
	staleReq.SetPathValue("id", id)
	a.complete(stale, staleReq)
	if stale.Code != http.StatusConflict {
		t.Fatalf("stale result should be rejected; status=%d body=%s", stale.Code, stale.Body.String())
	}
	valid := httptest.NewRecorder()
	validReq := httptest.NewRequest(http.MethodPost, "/internal/tasks/"+id+"/complete", bytes.NewReader(mustJSON(completeDef{ownership: ownership{WorkerID: wid, FencingToken: int64(fence)}, Output: json.RawMessage(`{"ok":true}`)})))
	validReq.SetPathValue("id", id)
	a.complete(valid, validReq)
	if valid.Code != http.StatusOK {
		t.Fatalf("valid completion failed: %d %s", valid.Code, valid.Body.String())
	}
	var status string
	if err := a.db.QueryRow(`SELECT status FROM workflows WHERE id=$1`, wf).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "COMPLETED" {
		t.Fatalf("workflow status=%s, want COMPLETED", status)
	}
}

func TestPostgresExpiredLeaseIsRequeuedAndFenced(t *testing.T) {
	a := integrationApp(t)
	_, task := seedOneTask(t, a, "RUNNING", 1, time.Now().Add(-time.Minute))
	var before int64
	if err := a.db.QueryRow(`SELECT fencing_token FROM tasks WHERE id=$1`, task).Scan(&before); err != nil {
		t.Fatal(err)
	}
	a.recoverExpired(context.Background())
	var status string
	var after int64
	var worker sql.NullString
	if err := a.db.QueryRow(`SELECT status,fencing_token,worker_id::text FROM tasks WHERE id=$1`, task).Scan(&status, &after, &worker); err != nil {
		t.Fatal(err)
	}
	if status != "RETRY_WAIT" {
		t.Fatalf("recovered status=%s, want RETRY_WAIT", status)
	}
	if after <= before {
		t.Fatalf("fencing token did not advance: before=%d after=%d", before, after)
	}
	if worker.Valid {
		t.Fatalf("recovered task still has worker owner %s", worker.String)
	}
}

func workerIDForTask(t *testing.T, a *app, task string) string {
	t.Helper()
	var id string
	if err := a.db.QueryRow(`SELECT worker_id::text FROM tasks WHERE id=$1`, task).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}
func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
