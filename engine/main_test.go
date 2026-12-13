package main

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestValidateDAG(t *testing.T) {
	tests := []struct {
		name    string
		tasks   []taskDef
		wantErr bool
	}{
		{"parallel and dependent tasks", []taskDef{{ID: "a"}, {ID: "b"}, {ID: "c", DependsOn: []string{"a", "b"}}}, false},
		{"cycle", []taskDef{{ID: "a", DependsOn: []string{"b"}}, {ID: "b", DependsOn: []string{"a"}}}, true},
		{"unknown dependency", []taskDef{{ID: "a", DependsOn: []string{"missing"}}}, true},
		{"self dependency", []taskDef{{ID: "a", DependsOn: []string{"a"}}}, true},
		{"duplicate id", []taskDef{{ID: "a"}, {ID: "a"}}, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := validateDAG(tt.tasks)
			if (err != nil) != tt.wantErr {
				t.Fatalf("validateDAG() error=%v, wantErr=%v", err, tt.wantErr)
			}
		})
	}
}

func TestEchoHandler(t *testing.T) {
	input := json.RawMessage(`{"order":"demo-1","amount":42}`)
	out, err := handleTask(context.Background(), nil, "echo", input, "")
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err = json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	if got["order"] != "demo-1" || got["amount"] != float64(42) {
		t.Fatalf("unexpected output: %s", out)
	}
}

func TestSleepHandlerHonorsCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := handleTask(ctx, nil, "sleep", json.RawMessage(`{"seconds":30}`), "")
	if err == nil {
		t.Fatal("expected canceled handler error")
	}
}

func TestTaskHandlerRejectsUnknownType(t *testing.T) {
	_, err := handleTask(context.Background(), nil, "unregistered", json.RawMessage(`{}`), "")
	if err == nil {
		t.Fatal("expected unknown handler to fail")
	}
}

func TestSleepHandlerReturnsAfterDuration(t *testing.T) {
	start := time.Now()
	out, err := handleTask(context.Background(), nil, "sleep", json.RawMessage(`{"seconds":0.01}`), "")
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) < 10*time.Millisecond {
		t.Fatal("sleep returned before requested duration")
	}
	if len(out) == 0 {
		t.Fatal("expected JSON output")
	}
}

func TestValidatePublicURLRejectsPrivateAndLocalHosts(t *testing.T) {
	for _, target := range []string{"http://127.0.0.1/", "http://localhost/", "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd"} {
		if err := validatePublicURL(context.Background(), target); err == nil {
			t.Errorf("expected %s to be rejected", target)
		}
	}
}

func TestWorkerReportOwnershipFieldsUseFlatJSON(t *testing.T) {
	payload, err := json.Marshal(completeDef{ownership: ownership{WorkerID: "worker-id", FencingToken: 7}, Output: json.RawMessage(`{"ok":true}`)})
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err = json.Unmarshal(payload, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded["workerId"] != "worker-id" || decoded["fencingToken"] != float64(7) {
		t.Fatalf("ownership fields were not flattened into request JSON: %s", payload)
	}
}
