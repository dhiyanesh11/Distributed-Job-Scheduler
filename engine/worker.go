package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"sync"
	"time"

	"github.com/google/uuid"
)

type claimedTask struct {
	ID             string          `json:"id"`
	WorkflowID     string          `json:"workflowId"`
	Type           string          `json:"type"`
	Input          json.RawMessage `json:"input"`
	Attempt        int             `json:"attempt"`
	WorkerID       string          `json:"workerId"`
	FencingToken   int64           `json:"fencingToken"`
	IdempotencyKey string          `json:"idempotencyKey"`
}

func runWorker(ctx context.Context) {
	base := env("ENGINE_URL", "http://localhost:7000")
	id := uuid.NewString()
	name := env("WORKER_NAME", "go-worker-"+id[:8])
	concurrency := 5
	if v := os.Getenv("WORKER_CONCURRENCY"); v != "" {
		if _, err := fmt.Sscanf(v, "%d", &concurrency); err != nil || concurrency < 1 || concurrency > 1000 {
			slog.Error("invalid WORKER_CONCURRENCY")
			return
		}
	}
	client := &http.Client{Timeout: 10 * time.Second}
	reg := workerDef{ID: id, Name: name, Hostname: hostname(), Concurrency: concurrency}
	for {
		if postJSON(ctx, client, base+"/internal/workers/register", reg, nil) == nil {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
	slog.Info("worker registered", "name", name, "id", id, "concurrency", concurrency)
	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup
	ticker := time.NewTicker(300 * time.Millisecond)
	heartbeat := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			wg.Wait()
			return
		case <-heartbeat.C:
			req, cancel := context.WithTimeout(ctx, 3*time.Second)
			err := postJSON(req, client, base+"/internal/workers/"+id+"/heartbeat", map[string]any{}, nil)
			cancel()
			if err != nil {
				slog.Warn("worker heartbeat failed", "error", err)
			}
		case <-ticker.C:
			if len(sem) >= concurrency {
				continue
			}
			var task claimedTask
			req, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := postJSON(req, client, base+"/internal/tasks/claim", claimDef{WorkerID: id, LeaseSeconds: 15}, &task)
			cancel()
			if err != nil {
				if !isNoWork(err) {
					slog.Warn("claim failed", "error", err)
				}
				continue
			}
			sem <- struct{}{}
			wg.Add(1)
			go func(t claimedTask) { defer wg.Done(); defer func() { <-sem }(); executeClaim(ctx, client, base, t) }(task)
		}
	}
}

func executeClaim(parent context.Context, client *http.Client, base string, t claimedTask) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	stop := make(chan struct{})
	var once sync.Once
	go func() {
		tick := time.NewTicker(5 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ctx.Done():
				return
			case <-tick.C:
				body := ownership{WorkerID: t.WorkerID, FencingToken: t.FencingToken}
				req, c := context.WithTimeout(ctx, 4*time.Second)
				err := postJSON(req, client, base+"/internal/tasks/"+t.ID+"/heartbeat", body, nil)
				c()
				if err != nil {
					slog.Warn("task lease renewal failed", "task", t.ID, "error", err)
					once.Do(cancel)
					return
				}
			}
		}
	}()
	output, err := handleTask(ctx, client, t.Type, t.Input, t.IdempotencyKey)
	close(stop)
	if err != nil {
		ctx2, c := context.WithTimeout(context.Background(), 5*time.Second)
		defer c()
		body := failDef{ownership: ownership{WorkerID: t.WorkerID, FencingToken: t.FencingToken}, Error: err.Error()}
		if e := postJSON(ctx2, client, base+"/internal/tasks/"+t.ID+"/fail", body, nil); e != nil {
			slog.Warn("failure report rejected", "task", t.ID, "error", e)
		}
		return
	}
	ctx2, c := context.WithTimeout(context.Background(), 5*time.Second)
	defer c()
	body := completeDef{ownership: ownership{WorkerID: t.WorkerID, FencingToken: t.FencingToken}, Output: output}
	if err := postJSON(ctx2, client, base+"/internal/tasks/"+t.ID+"/complete", body, nil); err != nil {
		slog.Warn("completion report rejected", "task", t.ID, "error", err)
	}
}

func handleTask(ctx context.Context, client *http.Client, typ string, input json.RawMessage, idempotencyKey string) (json.RawMessage, error) {
	var data map[string]any
	if len(input) > 0 {
		if err := json.Unmarshal(input, &data); err != nil {
			return nil, fmt.Errorf("invalid task input: %w", err)
		}
	}
	if data == nil {
		data = map[string]any{}
	}
	switch typ {
	case "echo":
		b, err := json.Marshal(data)
		return b, err
	case "sleep":
		seconds := 1.0
		if v, ok := data["seconds"].(float64); ok {
			seconds = v
		}
		if seconds < 0 || seconds > 3600 {
			return nil, fmt.Errorf("sleep seconds must be between 0 and 3600")
		}
		timer := time.NewTimer(time.Duration(seconds * float64(time.Second)))
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-timer.C:
		}
		return json.Marshal(map[string]any{"sleptSeconds": seconds})
	case "http_get":
		target, ok := data["url"].(string)
		if !ok || target == "" {
			return nil, fmt.Errorf("http_get requires an input.url")
		}
		if err := validatePublicURL(ctx, target); err != nil {
			return nil, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Idempotency-Key", idempotencyKey)
		safeClient := &http.Client{Timeout: 30 * time.Second, Transport: publicTransport()}
		resp, err := safeClient.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		if err != nil {
			return nil, err
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, fmt.Errorf("HTTP status %d: %s", resp.StatusCode, string(body))
		}
		var parsed any
		if json.Unmarshal(body, &parsed) == nil {
			return json.Marshal(map[string]any{"status": resp.StatusCode, "body": parsed})
		}
		return json.Marshal(map[string]any{"status": resp.StatusCode, "body": string(body)})
	default:
		return nil, fmt.Errorf("unsupported task type %q", typ)
	}
}

func validatePublicURL(ctx context.Context, raw string) error {
	u, err := url.ParseRequestURI(raw)
	if err != nil {
		return fmt.Errorf("invalid http_get URL")
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return fmt.Errorf("http_get requires a public http(s) URL without credentials")
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, u.Hostname())
	if err != nil || len(ips) == 0 {
		return fmt.Errorf("http_get host could not be resolved")
	}
	for _, item := range ips {
		if isNonPublicIP(item.IP) {
			return fmt.Errorf("http_get cannot reach private, local, or link-local addresses")
		}
	}
	return nil
}

func isNonPublicIP(ip net.IP) bool {
	return ip == nil || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() || ip.IsMulticast()
}

func publicTransport() *http.Transport {
	return &http.Transport{DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil || len(ips) == 0 {
			return nil, fmt.Errorf("http_get host could not be resolved")
		}
		for _, item := range ips {
			if isNonPublicIP(item.IP) {
				return nil, fmt.Errorf("http_get cannot reach private, local, or link-local addresses")
			}
		}
		return (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port))
	}}
}

func postJSON(ctx context.Context, client *http.Client, url string, body any, result any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent {
		return errNoWork
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("engine returned %d: %s", resp.StatusCode, string(msg))
	}
	if result != nil {
		return json.NewDecoder(resp.Body).Decode(result)
	}
	return nil
}

var errNoWork = fmt.Errorf("no work")

func isNoWork(err error) bool { return err == errNoWork }
func hostname() string {
	h, err := os.Hostname()
	if err != nil {
		return "unknown"
	}
	return h
}
