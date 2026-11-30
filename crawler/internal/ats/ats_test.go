package ats

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Kost90/job-radar-node/crawler/internal/httpx"
)

// serve answers every request with the fixture and records the request path.
func serve(t *testing.T, status int, body string) (*httpx.Client, string, *string) {
	t.Helper()
	var path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.RequestURI()
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	c := httpx.New()
	c.BaseDelay = time.Millisecond
	return c, srv.URL, &path
}

func fixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestGreenhouseMapsJobsAndTurnsHTMLIntoText(t *testing.T) {
	c, base, path := serve(t, 200, fixture(t, "greenhouse.sample.json"))
	jobs, err := NewGreenhouse(c, base).FetchJobs(context.Background(), "stripe")
	if err != nil {
		t.Fatal(err)
	}
	if *path != "/stripe/jobs?content=true" {
		t.Errorf("path = %q", *path)
	}
	if len(jobs) != 2 {
		t.Fatalf("got %d jobs, want 2", len(jobs))
	}
	j := jobs[0]
	if j.ID != "8172487" || j.Title != "Abuse Investigator" || j.Location != "Dublin" || j.Source != Greenhouse || j.Company != "stripe" {
		t.Errorf("job = %+v", j)
	}
	if strings.Contains(j.Description, "<") || strings.Contains(j.Description, "&lt;") || j.Description == "" {
		t.Errorf("description still holds HTML: %.120q", j.Description)
	}
	if j.UpdatedAt.IsZero() {
		t.Error("updated_at did not parse")
	}
}

func TestGreenhouse404IsHTTPError(t *testing.T) {
	c, base, _ := serve(t, 404, "not found")
	_, err := NewGreenhouse(c, base).FetchJobs(context.Background(), "nope")
	var he *httpx.HTTPError
	if !errors.As(err, &he) || he.Status != 404 {
		t.Fatalf("err = %v, want HTTP 404", err)
	}
}

func TestAshbySkipsUnlistedJobs(t *testing.T) {
	c, base, path := serve(t, 200, fixture(t, "ashby.json"))
	jobs, err := NewAshby(c, base).FetchJobs(context.Background(), "example")
	if err != nil {
		t.Fatal(err)
	}
	if *path != "/example" {
		t.Errorf("path = %q", *path)
	}
	if len(jobs) != 1 {
		t.Fatalf("got %d jobs, want 1 (the unlisted one is skipped)", len(jobs))
	}
	if j := jobs[0]; j.Source != Ashby || j.Title != "Senior Backend Engineer" || j.ID != "4f1b2c3d-0000-4000-8000-000000000001" {
		t.Errorf("job = %+v", j)
	}
	want := time.Date(2026, 10, 1, 9, 0, 0, 0, time.UTC)
	if !jobs[0].UpdatedAt.Equal(want) {
		t.Errorf("updatedAt = %v, want %v", jobs[0].UpdatedAt, want)
	}
}

func TestAshbySample(t *testing.T) {
	c, base, _ := serve(t, 200, fixture(t, "ashby.sample.json"))
	jobs, err := NewAshby(c, base).FetchJobs(context.Background(), "example")
	if err != nil || len(jobs) == 0 {
		t.Fatalf("jobs = %d, err = %v", len(jobs), err)
	}
}

func TestWorkableBuildsLocationFromParts(t *testing.T) {
	c, base, path := serve(t, 200, fixture(t, "workable.json"))
	jobs, err := NewWorkable(c, base).FetchJobs(context.Background(), "example")
	if err != nil {
		t.Fatal(err)
	}
	if *path != "/example?details=true" {
		t.Errorf("path = %q", *path)
	}
	if len(jobs) != 1 {
		t.Fatalf("got %d jobs", len(jobs))
	}
	j := jobs[0]
	if j.Location != "Berlin, Germany" || j.ID != "AB12CD34EF" || j.Description != "We use TypeScript & AWS." {
		t.Errorf("job = %+v", j)
	}
	if !j.UpdatedAt.Equal(time.Date(2026, 10, 5, 0, 0, 0, 0, time.UTC)) {
		t.Errorf("a plain date must parse: %v", j.UpdatedAt)
	}
}

func TestWorkableFallsBackToRemote(t *testing.T) {
	body := `{"jobs":[{"shortcode":"X","title":"t","published_on":"2026-10-05","url":"https://a/x","city":null,"state":"","telecommuting":true}]}`
	c, base, _ := serve(t, 200, body)
	jobs, err := NewWorkable(c, base).FetchJobs(context.Background(), "example")
	if err != nil {
		t.Fatal(err)
	}
	if jobs[0].Location != "Remote" {
		t.Errorf("location = %q", jobs[0].Location)
	}
}

func TestWorkableSample(t *testing.T) {
	c, base, _ := serve(t, 200, fixture(t, "workable.sample.json"))
	jobs, err := NewWorkable(c, base).FetchJobs(context.Background(), "example")
	if err != nil || len(jobs) == 0 {
		t.Fatalf("jobs = %d, err = %v", len(jobs), err)
	}
}

func TestMalformedResponsesFailTheBoard(t *testing.T) {
	cases := []struct {
		name string
		src  func(*httpx.Client, string) Source
		body string
		want string
	}{
		{"greenhouse missing title", NewGreenhouse, `{"jobs":[{"id":1,"updated_at":"2026-10-01T00:00:00Z","absolute_url":"https://a","location":{"name":"x"}}]}`, "jobs[0].title"},
		{"greenhouse missing location", NewGreenhouse, `{"jobs":[{"id":1,"title":"t","updated_at":"2026-10-01T00:00:00Z","absolute_url":"https://a"}]}`, "jobs[0].location.name"},
		{"ashby no jobs key", NewAshby, `{"postings":[]}`, "missing jobs"},
		{"ashby null id", NewAshby, `{"jobs":[{"id":null,"title":"t","publishedAt":"x","jobUrl":"https://a","location":"l"}]}`, "jobs[0].id"},
		{"workable missing url", NewWorkable, `{"jobs":[{"shortcode":"X","title":"t","published_on":"2026-10-05"}]}`, "jobs[0].url"},
		{"wrong type", NewGreenhouse, `{"jobs":[{"id":"not a number"}]}`, "decode"},
		{"not json", NewAshby, `<html>`, "decode"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, base, _ := serve(t, 200, tc.body)
			_, err := tc.src(c, base).FetchJobs(context.Background(), "b")
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want it to mention %q", err, tc.want)
			}
		})
	}
}

func TestParseTime(t *testing.T) {
	cases := map[string]time.Time{
		"2026-10-07T19:02:27-04:00":     time.Date(2026, 10, 7, 23, 2, 27, 0, time.UTC),
		"2026-10-16T00:42:17.137+00:00": time.Date(2026, 10, 16, 0, 42, 17, 137e6, time.UTC),
		"2026-10-05":                    time.Date(2026, 10, 5, 0, 0, 0, 0, time.UTC),
		"yesterday":                     {},
		"":                              {},
	}
	for in, want := range cases {
		if got := parseTime(in); !got.Equal(want) {
			t.Errorf("parseTime(%q) = %v, want %v", in, got, want)
		}
	}
}
