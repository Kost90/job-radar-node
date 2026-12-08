package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Kost90/job-radar-node/crawler/internal/contract"
)

func msg(id, title string) contract.JobMatchedV1 {
	return contract.JobMatchedV1{
		Contract: "job-matched",
		Version:  1,
		RunID:    "local",
		Job:      contract.JobV1{ID: id, Title: title, Company: "acme"},
	}
}

func readLines(t *testing.T, path string) []contract.JobMatchedV1 {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []contract.JobMatchedV1
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		var m contract.JobMatchedV1
		if err := json.Unmarshal(sc.Bytes(), &m); err != nil {
			t.Fatalf("line %q: %v", sc.Text(), err)
		}
		out = append(out, m)
	}
	if err := sc.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestSaveNDJSON(t *testing.T) {
	tests := []struct {
		name     string
		existing string // file content before the save; "" = no file
		msgs     []contract.JobMatchedV1
		wantIDs  []string
	}{
		{name: "new file", msgs: []contract.JobMatchedV1{msg("1", "Go"), msg("2", "Node")}, wantIDs: []string{"1", "2"}},
		{name: "overwrites", existing: "old line\nanother\n", msgs: []contract.JobMatchedV1{msg("3", "TS")}, wantIDs: []string{"3"}},
		{name: "no messages", existing: "old line\n", msgs: nil, wantIDs: nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "jobs.ndjson")
			if tt.existing != "" {
				if err := os.WriteFile(path, []byte(tt.existing), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if err := saveNDJSON(path, tt.msgs); err != nil {
				t.Fatal(err)
			}
			got := readLines(t, path)
			if len(got) != len(tt.wantIDs) {
				t.Fatalf("got %d lines, want %d", len(got), len(tt.wantIDs))
			}
			for i, id := range tt.wantIDs {
				if got[i].Job.ID != id {
					t.Errorf("line %d: id %q, want %q", i, got[i].Job.ID, id)
				}
			}
			entries, _ := os.ReadDir(dir)
			if len(entries) != 1 {
				t.Errorf("temp files left behind: %v", entries)
			}
		})
	}
}

func TestShouldSave(t *testing.T) {
	failed := errors.New("every company failed")
	tests := []struct {
		name        string
		runErr      error
		interrupted error
		messages    int
		want        bool
	}{
		{name: "complete run", messages: 25, want: true},
		{name: "complete run, nothing matched", messages: 0, want: true},
		{name: "run error but some messages", runErr: failed, messages: 3, want: true},
		{name: "every board failed", runErr: failed, messages: 0, want: false},
		{name: "interrupted, partial results", interrupted: context.Canceled, messages: 10, want: false},
		{name: "interrupted, nothing", interrupted: context.Canceled, messages: 0, want: false},
		{name: "interrupted and failed", runErr: failed, interrupted: context.Canceled, messages: 2, want: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := shouldSave(tt.runErr, tt.interrupted, tt.messages); got != tt.want {
				t.Errorf("shouldSave = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestSaveNDJSONMissingDir(t *testing.T) {
	dir := t.TempDir()
	if err := saveNDJSON(filepath.Join(dir, "nope", "jobs.ndjson"), []contract.JobMatchedV1{msg("1", "x")}); err == nil {
		t.Fatal("want an error for a missing directory")
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		t.Errorf("left files behind: %v", entries)
	}
}

func TestWriteNDJSONKeepsHTML(t *testing.T) {
	var buf bytes.Buffer
	if err := writeNDJSON(&buf, []contract.JobMatchedV1{msg("1", "Go <dev> & co")}); err != nil {
		t.Fatal(err)
	}
	// json.Encoder escapes <, > and & as u003c... unless SetEscapeHTML(false)
	if !strings.Contains(buf.String(), "Go <dev> & co") || strings.Contains(buf.String(), "u003c") {
		t.Errorf("titles must not be HTML-escaped: %s", buf.String())
	}
}
